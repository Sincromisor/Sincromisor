import type { Camera, Scene } from "three";
import { Vector3 } from "three";
import { isLookingGlassXrSession } from "../lookingGlass/lookingGlassXrBaseLayer";
import type { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import type { VrmContactShadow } from "./vrmContactShadow";
import { VrmFrameRateLimiter } from "./vrmFrameRateLimit";
import type { VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import type { VrmSceneQualityCoordinator } from "./vrmSceneQualityCoordinator";
import type { RenderableSceneRenderer } from "./vrmSceneRendererLifecycle";
import { startRendererAnimationLoop } from "./vrmSceneRendererLifecycle";

/** ループ停止と消去描画に必要な描画器の最小インターフェース。 */
export type PausableSceneRenderer = Pick<RenderableSceneRenderer, "setAnimationLoop" | "render">;

/**
 * 描画器のアニメーションループを停止する。
 *
 * Three.js r187 の `WebGPURenderer.setAnimationLoop(null)` はアプリ側コールバックを解除するだけで、
 * 内部 `Animation` が毎フレーム回す `requestAnimationFrame` と `nodeFrame.update()` を止めない。
 * 内部ループの `stop()` が存在する場合は併せて停止し、非表示中や破棄時の CPU・タイマー消費を防ぐ。
 * 再開時は `setAnimationLoop(callback)` または `render()` が `Animation.start()` を自動で再起動する。
 */
export function stopRendererAnimationLoop(
    renderer: Pick<PausableSceneRenderer, "setAnimationLoop">,
): void {
    void renderer.setAnimationLoop(null);
    if ("_animation" in renderer) {
        const animation = (renderer as { _animation?: unknown })._animation; // reason: Three.js r187 の公開型に無い内部 Animation.stop() を安全に検出し、非表示中の rAF 継続を止める。
        if (
            animation &&
            typeof animation === "object" &&
            "stop" in animation &&
            typeof animation.stop === "function"
        ) {
            animation.stop();
        }
    }
}

/**
 * 非表示休止へ入るときに 1 フレームだけ消去を描画し、Three.js 内部ループを含めて停止する。
 * `render()` が内部 `Animation.start()` を起こすため、必ず `render()` の直後に停止を呼ぶ。
 */
export function pauseHiddenSceneRenderer(
    renderer: PausableSceneRenderer,
    scene: Scene,
    camera: Camera,
): void {
    renderer.render(scene, camera);
    stopRendererAnimationLoop(renderer);
}

/**
 * キャラクター可視状態の変化に応じて、通常画面の描画ループ休止と安全な再開を調停する。
 *
 * - 非表示へ遷移し休止可能であれば 1 フレームだけ消去描画してループを止める。
 * - 再表示へ遷移した際は、描画器が一時喪失中でも次回更新で姿勢・口形・揺れ物が跳ばないよう
 *   必ずモーションタイマーを初期化する。
 */
export function syncHiddenRenderPause(params: {
    wasVisible: boolean;
    visible: boolean;
    pausedForHidden: boolean;
    shouldPause: boolean;
    renderer: PausableSceneRenderer | undefined;
    startRequested: boolean;
    scene: Scene;
    camera: Camera | undefined;
    resetMotionTimer: () => void;
    resumeLoop: () => void;
}): boolean {
    if (!params.visible) {
        if (!params.shouldPause) return params.pausedForHidden;
        if (!params.pausedForHidden && params.renderer && params.camera && params.startRequested) {
            pauseHiddenSceneRenderer(params.renderer, params.scene, params.camera);
            return true;
        }
        return params.pausedForHidden;
    }
    const needsTimerReset = params.pausedForHidden || (!params.wasVisible && params.shouldPause);
    if (needsTimerReset) {
        params.resetMotionTimer();
    }
    if (params.pausedForHidden && params.renderer && params.startRequested) {
        params.resumeLoop();
    }
    return false;
}

/** キャラクター可視状態の反映・タイマー/品質ウォームアップ初期化・描画ループ休止を一括実行する。 */
export function applyCharacterVisibilityState(params: {
    wasVisible: boolean;
    visible: boolean;
    pausedForHidden: boolean;
    shouldPause: boolean;
    renderer: PausableSceneRenderer | undefined;
    startRequested: boolean;
    scene: Scene;
    camera: Camera | undefined;
    vrmCharacterManager: Pick<VRMCharacterManager, "setVisible" | "resetMotionTimer">;
    indoorEffects?: Pick<VrmIndoorSceneEffects, "setCharacterVisible">;
    contactShadow?: Pick<VrmContactShadow, "visible">;
    quality?: Pick<VrmSceneQualityCoordinator, "resetEvaluation">;
    resumeLoop: () => void;
}): boolean {
    params.vrmCharacterManager.setVisible(params.visible);
    params.indoorEffects?.setCharacterVisible(params.visible);
    if (params.contactShadow) params.contactShadow.visible = params.visible;
    return syncHiddenRenderPause({
        wasVisible: params.wasVisible,
        visible: params.visible,
        pausedForHidden: params.pausedForHidden,
        shouldPause: params.shouldPause,
        renderer: params.renderer,
        startRequested: params.startRequested,
        scene: params.scene,
        camera: params.camera,
        resetMotionTimer: () => {
            params.vrmCharacterManager.resetMotionTimer?.();
            params.quality?.resetEvaluation();
        },
        resumeLoop: params.resumeLoop,
    });
}

/** 1 フレーム分の FPS 上限・静止待機間引き・品質評価コールバックをまとめて決定する。 */
function resolveLoopFramePacing(params: {
    frameTimeMs: number | undefined;
    xrMode: boolean;
    renderer: RenderableSceneRenderer;
    camera: Camera;
    frameRateLimiter: VrmFrameRateLimiter;
    quality?: Pick<
        VrmSceneQualityCoordinator,
        "isAutoEvaluating" | "onAnimationFrame" | "getTargetMaxFps"
    > &
        Partial<Pick<VrmSceneQualityCoordinator, "resolveIdleFrameRate" | "resetEvaluation">>;
}): { shouldRender: boolean; onFrameStart?: (frameStartMs: number) => void } {
    const isPresentingXr = Boolean(params.renderer.xr?.isPresenting);
    const isLookingGlass = isLookingGlassXrSession(params.renderer.xr?.getSession?.());
    const bypass = isPresentingXr || params.xrMode || isLookingGlass;
    const sampleNowMs =
        typeof params.frameTimeMs === "number" && Number.isFinite(params.frameTimeMs)
            ? params.frameTimeMs
            : performance.now();
    const idleDecision = params.quality?.resolveIdleFrameRate?.({
        nowMs: sampleNowMs,
        bypass,
        camera: params.camera,
    });
    // 静止待機から通常レートへ戻る瞬間は間隔制限と自動品質評価窓を初期化し、
    // このフレームを即時描画しつつ 15fps 由来の一発目の間隔を GPU 負荷と誤認させない。
    if (idleDecision?.exitedIdle) {
        params.frameRateLimiter.reset();
        params.quality?.resetEvaluation?.();
    }
    const targetMaxFps = idleDecision
        ? idleDecision.effectiveMaxFps
        : bypass
          ? undefined
          : params.quality?.getTargetMaxFps?.();
    if (!params.frameRateLimiter.shouldRender(sampleNowMs, targetMaxFps)) {
        return { shouldRender: false };
    }
    const idleThrottled = Boolean(idleDecision?.idleThrottled);
    const onFrameStart =
        !isPresentingXr && !idleThrottled && params.quality?.isAutoEvaluating()
            ? (frameStartMs: number) =>
                  params.quality?.onAnimationFrame(frameStartMs, isPresentingXr)
            : undefined;
    return { shouldRender: true, onFrameStart };
}

/**
 * 描画ループ開始時の非表示休止判定と、休止しない場合のループ登録・初回描画を一括で調停する。
 * `beginRenderLoop` と `setCharacterVisible` で非表示時の消去描画・停止ルールを一致させる。
 */
export function startOrPauseSceneLoop(params: {
    characterVisible: boolean;
    shouldPause: boolean;
    xrMode: boolean;
    renderer: RenderableSceneRenderer;
    scene: Scene;
    camera: Camera;
    vrmCharacterManager: Pick<VRMCharacterManager, "characterPosition">;
    quality?: Pick<
        VrmSceneQualityCoordinator,
        "isAutoEvaluating" | "onAnimationFrame" | "getTargetMaxFps"
    > &
        Partial<Pick<VrmSceneQualityCoordinator, "resolveIdleFrameRate" | "resetEvaluation">>;
    isCurrent: () => boolean;
    renderFrame: (onFrameStart?: (frameStartMs: number) => void) => void;
}): { pausedForHidden: boolean; registration?: Promise<void> } {
    if (!params.characterVisible && params.shouldPause) {
        pauseHiddenSceneRenderer(params.renderer, params.scene, params.camera);
        return { pausedForHidden: true };
    }
    const frameRateLimiter = new VrmFrameRateLimiter();
    const registration = startRendererAnimationLoop(
        params.renderer,
        (frameTimeMs) => {
            if (!params.isCurrent()) return;
            const pacing = resolveLoopFramePacing({
                frameTimeMs,
                xrMode: params.xrMode,
                renderer: params.renderer,
                camera: params.camera,
                frameRateLimiter,
                quality: params.quality,
            });
            if (!pacing.shouldRender) return;
            params.renderFrame(pacing.onFrameStart);
        },
        () => !params.isCurrent(),
    );
    // モデル読込失敗と並行して登録が失敗しても未処理拒否を残さない。
    void registration.catch(() => undefined);
    if (params.xrMode) params.vrmCharacterManager.characterPosition = new Vector3(0, 0, 0);
    else params.renderFrame();
    return { pausedForHidden: false, registration };
}
