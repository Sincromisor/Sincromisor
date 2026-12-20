import type { VRM } from "@pixiv/three-vrm";
import { CharacterBehaviorState } from "../behavior/characterBehaviorState";
import {
    VrmAdaptiveQualityPolicy,
    type VrmQualityMode,
    type VrmQualitySnapshot,
} from "./vrmAdaptiveQuality";
import type { VrmRenderQualityPreset } from "./vrmAdaptiveQualityTiers";
import {
    attachIdleActivityListeners,
    sampleCharacterBehaviorActivity,
    type VrmIdleBehaviorSample,
    type VrmIdleCameraPose,
    VrmIdleFrameRateController,
    type VrmIdleFrameRateDecision,
} from "./vrmIdleFrameRateController";
import type { VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import { VrmOutlineQualityController } from "./vrmOutlineQuality";
import type { VrmRenderMetricsCollector } from "./vrmRenderMetrics";
import { clampRenderResolutionScale } from "./vrmRenderResolution";
import type { VRMSceneOptions } from "./vrmSceneRendererLifecycle";

/**
 * `VRMScene` 向けの品質調停器を構築し、計測窓口・室内効果・解像度更新口へ接続する。
 * 自動品質制御・静止待機 FPS 制御は通常画面（`simple-vrm` かつ非 XR）でのみ有効化し、
 * `motion-debug`・Looking Glass・XR ページは固定を保つ。
 */
export function createVrmSceneQualityCoordinator(params: {
    options: VRMSceneOptions;
    indoorEffects?: VrmIndoorSceneEffects;
    renderMetrics?: VrmRenderMetricsCollector;
    applyResolutionScale?: (scale: number) => void;
}): VrmSceneQualityCoordinator {
    const isSimpleVrmPage =
        (params.options.rendererPage ?? "simple-vrm") === "simple-vrm" && !params.options.xrMode;
    const quality = new VrmSceneQualityCoordinator({
        autoEnabled: isSimpleVrmPage,
        idleThrottleEnabled: isSimpleVrmPage,
        interactionTarget: params.options.characterControlLayer,
        readBehaviorSample: (nowMs) =>
            sampleCharacterBehaviorActivity(CharacterBehaviorState.getManager().getSnapshot(nowMs)),
        sceneUsesUpperBodyShadows: () => params.indoorEffects?.sceneUsesUpperBodyShadows() ?? false,
        applyResolutionScale: (scale) => params.applyResolutionScale?.(scale),
        applyUpperBodyShadowsAllowed: (allowed) =>
            params.indoorEffects?.setUpperBodyShadowsEnabled(allowed),
    });
    params.renderMetrics?.attachQualityControl({
        getSnapshot: () => quality.getSnapshot(),
        setQualityMode: (mode) => quality.setQualityMode(mode),
    });
    return quality;
}

/**
 * `VRMScene` と品質判定・輪郭制御・解像度・落ち影・静止待機 FPS 制御の適用を束ねる調停クラス。
 * `VRMScene` 本体を肥大化させず、モデル交換・シーン切替・OBS固定・タブ復帰の整合を一括で保つ。
 */
export class VrmSceneQualityCoordinator {
    private readonly policy: VrmAdaptiveQualityPolicy;
    private readonly outlines = new VrmOutlineQualityController();
    private readonly idleFrameRate: VrmIdleFrameRateController;
    private readonly idleThrottleEnabled: boolean;
    private readonly readBehaviorSample?: (nowMs: number) => VrmIdleBehaviorSample | undefined;
    private manualResolutionScale?: number;
    private lastAppliedSettingsPreset?: VrmRenderQualityPreset;
    private cleanupVisibilityListener?: () => void;
    private cleanupInteractionListeners?: () => void;

    constructor(
        private readonly hooks: {
            autoEnabled: boolean;
            isObsBrowser?: boolean;
            idleThrottleEnabled?: boolean;
            idleGraceMs?: number;
            idleFps?: number;
            interactionTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
            readBehaviorSample?: (nowMs: number) => VrmIdleBehaviorSample | undefined;
            sceneUsesUpperBodyShadows: () => boolean;
            applyResolutionScale: (scale: number) => void;
            applyUpperBodyShadowsAllowed: (allowed: boolean) => void;
        },
    ) {
        this.policy = new VrmAdaptiveQualityPolicy({
            autoEnabled: hooks.autoEnabled,
            isObsBrowser: hooks.isObsBrowser,
        });
        this.idleThrottleEnabled = hooks.idleThrottleEnabled ?? hooks.autoEnabled;
        this.readBehaviorSample = hooks.readBehaviorSample;
        this.idleFrameRate = new VrmIdleFrameRateController({
            idleGraceMs: hooks.idleGraceMs,
            idleFps: hooks.idleFps,
        });
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
            const onVisibility = () => {
                this.policy.resetEvaluation();
                if (document.visibilityState !== "hidden") {
                    this.idleFrameRate.markActive();
                }
            };
            document.addEventListener("visibilitychange", onVisibility);
            this.cleanupVisibilityListener = () =>
                document.removeEventListener("visibilitychange", onVisibility);
        }
        this.cleanupInteractionListeners = attachIdleActivityListeners(
            hooks.interactionTarget,
            () => this.idleFrameRate.markActive(),
        );
    }

    /** 現在の品質段階・実効解像度スケール・輪郭省略数・落ち影許可状態・FPS上限を返す。 */
    getSnapshot(): VrmQualitySnapshot {
        const profile = this.policy.getEffectiveProfile();
        return {
            mode: this.policy.getMode(),
            effectiveTier: profile.tier,
            obsLocked: this.policy.isObsLocked(),
            resolutionScale: this.getEffectiveResolutionScale(),
            omitSecondaryOutlines: profile.omitSecondaryOutlines,
            omittedOutlineCount: this.outlines.getOmittedOutlineCount(),
            allowUpperBodyShadows: profile.allowUpperBodyShadows,
            maxFps: this.getTargetMaxFps(),
        };
    }

    /** 継続描画ループに適用すべきフレームレート上限を返す。OBS固定時は常に無制限（undefined）。 */
    getTargetMaxFps(): number | undefined {
        if (this.policy.isObsLocked()) return undefined;
        return this.policy.getEffectiveProfile().maxFps;
    }

    /** 静止待機状態と除外条件（OBS固定・XR・Looking Glass・対象外ページ）を踏まえた実効 FPS 上限を返す。 */
    resolveIdleFrameRate(params: {
        nowMs: number;
        bypass: boolean;
        camera?: Partial<VrmIdleCameraPose>;
    }): VrmIdleFrameRateDecision {
        const bypass = params.bypass || !this.idleThrottleEnabled || this.policy.isObsLocked();
        const baseTargetMaxFps = params.bypass ? undefined : this.getTargetMaxFps();
        return this.idleFrameRate.evaluate({
            nowMs: params.nowMs,
            baseTargetMaxFps,
            bypass,
            camera: params.camera,
            behavior: this.readBehaviorSample?.(params.nowMs),
        });
    }

    /** 外部イベントから静止待機を即時解除する。 */
    markRenderActivity(): void {
        this.idleFrameRate.markActive();
    }

    /** OBS ブラウザーソースまたは OBS 透過シーンにより品質・解像度が固定されているかを返す。 */
    isObsLocked(): boolean {
        return this.policy.isObsLocked();
    }

    /** 自動品質制御のために継続フレームの開始時刻観測が必要かを返す。 */
    isAutoEvaluating(): boolean {
        return this.policy.isAutoEvaluating();
    }

    /** 実効の内部解像度スケールを返す。OBS固定時は常に 1.0。 */
    getEffectiveResolutionScale(): number {
        if (this.policy.isObsLocked()) return 1.0;
        if (this.manualResolutionScale !== undefined) return this.manualResolutionScale;
        return this.policy.getEffectiveProfile().resolutionScale;
    }

    /** 試験・直接制御から解像度スケールを明示指定した場合に記憶し、自動判定をリセットする。 */
    setManualResolutionScale(scale: number): void {
        this.manualResolutionScale = clampRenderResolutionScale(scale);
        this.policy.resetEvaluation();
        this.idleFrameRate.markActive();
    }

    /** 品質モード（`"auto"` / `"low-gpu"` / 試験固定段階）を切り替える。同値指定時は判定履歴を維持する。 */
    setQualityMode(mode: VrmQualityMode): void {
        if (this.policy.getMode() === mode && this.manualResolutionScale === undefined) {
            return;
        }
        this.manualResolutionScale = undefined;
        this.policy.setMode(mode);
        this.idleFrameRate.markActive();
        this.applyCurrentProfile();
    }

    /**
     * 利用者設定の品質プリセット（`"auto"` / `"low-gpu"`）を反映する。
     * 前回適用した設定値と同じ場合は何もしないことで、他設定の通知や窓辺時計更新による
     * 自動品質判定リセットおよび開発用固定指定の上書きを防ぐ。
     */
    applySettingsQualityPreset(preset: VrmRenderQualityPreset): void {
        if (this.lastAppliedSettingsPreset === preset) return;
        this.lastAppliedSettingsPreset = preset;
        this.setQualityMode(preset);
    }

    /** 会話シーンの切り替えに追従し、OBS 透過シーン時は `full` 固定へ移し、常にウォームアップをやり直す。 */
    onConversationSceneChanged(isObsScene: boolean): void {
        this.policy.setObsSceneLocked(isObsScene);
        this.policy.resetEvaluation();
        this.idleFrameRate.markActive();
        this.applyCurrentProfile();
    }

    /** 採用モデルの交換時に旧モデルの輪郭材質を復元し、新モデルへ現在の品質段階を適用する。 */
    onModelAdopted(vrm: VRM | undefined): void {
        this.outlines.setModel(vrm);
        this.policy.resetEvaluation();
        this.idleFrameRate.markActive();
        this.applyCurrentProfile();
    }

    /** 非表示再開・XR終了・デバイス喪失復旧時にウォームアップをやり直す。 */
    resetEvaluation(): void {
        this.policy.resetEvaluation();
        this.idleFrameRate.markActive();
    }

    /** 継続描画ループのフレーム開始時刻（`performance.now()`）を品質判定へ渡し、段階変化時のみ更新する。 */
    onAnimationFrame(frameStartMs: number, pausedOrPresenting = false): void {
        if (pausedOrPresenting) return;
        const changed = this.policy.recordFrame(frameStartMs, {
            hasReducibleOutlines: this.outlines.hasReducibleOutlines(),
            sceneUsesUpperBodyShadows: this.hooks.sceneUsesUpperBodyShadows(),
        });
        if (changed) this.applyCurrentProfile();
    }

    /** シーン破棄時に材質の可視状態とイベント購読を回収する。 */
    dispose(): void {
        this.cleanupVisibilityListener?.();
        this.cleanupVisibilityListener = undefined;
        this.cleanupInteractionListeners?.();
        this.cleanupInteractionListeners = undefined;
        this.outlines.restore();
    }

    private applyCurrentProfile(): void {
        const profile = this.policy.getEffectiveProfile();
        this.outlines.setOmitSecondaryOutlines(profile.omitSecondaryOutlines);
        this.hooks.applyUpperBodyShadowsAllowed(profile.allowUpperBodyShadows);
        this.hooks.applyResolutionScale(this.getEffectiveResolutionScale());
    }
}
