/**
 * 1 フレームの環境更新→キャラクター更新→3D 描画を実行し、
 * 描画計測や品質制御の開始時刻通知の有無に応じて最小オーバーヘッドで切り替える。
 */
import type { Camera, Scene } from "three";
import type { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import { runMeasuredRenderFrame, type VrmRenderMetricsCollector } from "./vrmRenderMetrics";
import type { RenderableSceneRenderer } from "./vrmSceneRendererLifecycle";

/** 1フレームの環境→キャラクター→描画を、計測・品質判定の有無に応じて最小オーバーヘッドで実行する。 */
export function executeVrmSceneFrame(params: {
    renderer: RenderableSceneRenderer;
    scene: Scene;
    camera: Camera;
    renderMetrics?: VrmRenderMetricsCollector;
    updateScene: () => void;
    vrmCharacterManager: Pick<VRMCharacterManager, "update" | "getLatestLiveInputTiming">;
    onFrameStart?: (frameStartMs: number) => void;
    nowMs?: number;
}): void {
    const { renderer, scene, camera, renderMetrics, vrmCharacterManager, onFrameStart, nowMs } =
        params;
    const metricsEnabled = Boolean(renderMetrics?.isEnabled());
    if (!metricsEnabled && !onFrameStart) {
        params.updateScene();
        vrmCharacterManager.update(nowMs);
        renderer.render(scene, camera);
        return;
    }
    // 計測基盤の frameIntervalMs と自動品質制御の負荷判定が同一の performance.now() 時刻源を共有する。
    const frameStartMs = performance.now();
    if (metricsEnabled) {
        runMeasuredRenderFrame({
            collector: renderMetrics,
            renderer,
            frameStartMs,
            updateScene: params.updateScene,
            updateCharacter: () => vrmCharacterManager.update(nowMs),
            render: () => renderer.render(scene, camera),
            readLiveInput: () => vrmCharacterManager.getLatestLiveInputTiming?.(),
        });
    } else {
        params.updateScene();
        vrmCharacterManager.update(nowMs);
        renderer.render(scene, camera);
    }
    onFrameStart?.(frameStartMs);
}
