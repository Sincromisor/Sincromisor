/**
 * motion-debug の VRM scene、retarget config、render loop、snapshot 取得を所有する lifecycle module。
 * camera / tracker source は受け取るだけで、MediaStream や Worker lifecycle は扱わない。
 */
import type { SincroPoseRetargetConfig } from "../../character/retargeting/sincroPoseRetargeter";
import {
    SincroPoseSettingsModel,
    type SincroPoseTuningConfig,
} from "../../character/runtime/sincroPoseSettingsModel";
import { readVrmRendererForceWebGlOverride } from "../../character/scene/vrmRendererBackend";
import type { VrmRenderBackendKind } from "../../character/scene/vrmRenderMetricsStats";
import { VRMScene, type VRMSceneOptions } from "../../character/scene/vrmScene";
import { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import type { MotionDebugFrameCapture } from "./motionDebugFrameCapture";
import type { MotionDebugPoseOverlayRenderer } from "./poseOverlayRenderer";
import type { MotionDebugRenderMetrics, MotionDebugRetargetUiConfig } from "./types";

const SNAPSHOT_RENDER_INTERVAL_MS = 180;

export type MotionDebugSceneRuntimeParams = {
    characterRoot: HTMLDivElement;
    characterControlLayer: HTMLDivElement;
    vrmUrl: string;
    initialRetargetConfig: MotionDebugRetargetUiConfig;
    video: HTMLVideoElement;
    overlayRenderer: MotionDebugPoseOverlayRenderer;
    getLatestPoseSnapshot: () => SincroPoseMotionSnapshot;
    renderSnapshot: () => void;
    /** 比較・試験用の WebGL 2 固定指定。未指定時は自動選択（WebGPU優先）を使う。 */
    forceWebGL?: boolean;
    /** 単体試験で非同期描画器初期化を制御するための任意のDI口。 */
    createWebGpuRenderer?: VRMSceneOptions["createWebGpuRenderer"];
    /** 描画器とVRMモデルの初期準備が完了した際の通知。 */
    onSceneReady?: (backend: VrmRenderBackendKind) => void;
    /** 描画器またはVRMモデルの初期化失敗を画面へ可視化するための通知。 */
    onSceneError?: (error: unknown) => void;
};

export class MotionDebugSceneRuntime {
    private readonly scene: VRMScene;
    private readonly poseSettings = new SincroPoseSettingsModel();
    private readonly readyPromise: Promise<void>;
    private sceneState: "pending" | "ready" | "error" = "pending";
    private sceneError?: unknown;
    private overlayLoopRunning = false;
    private overlayRafId?: number;
    private disposed = false;
    private lastSnapshotRenderedAtMs = 0;
    private renderFps = 0;
    private renderFrames = 0;
    private renderFpsStartedAtMs = performance.now();

    constructor(private readonly params: MotionDebugSceneRuntimeParams) {
        // 独立ページの診断保存先はページ側で所有し、描画側へ取得処理を持ち込まない。
        const diagnostics = DebugConsoleManager.getManager();
        this.scene = new VRMScene({
            diagnostics: {
                onEmotionLog: (message) => diagnostics.addTextChannelLog(message),
                onAvatarMotionProfile: (profile) => diagnostics.updateAvatarMotionProfile(profile),
                onPoseRetargetFrame: (frame) => diagnostics.updateSincroPoseRetargetFrame(frame),
                onComposerSummary: (summary) =>
                    diagnostics.updateSincroComposerDryRunSummary(summary),
                onComposerResult: (result) => diagnostics.updateSincroComposerDryRunResult(result),
            },
            canvasRoot: params.characterRoot,
            characterControlLayer: params.characterControlLayer,
            vrmUrl: params.vrmUrl,
            xrMode: false,
            rendererPage: "motion-debug",
            forceWebGL: params.forceWebGL ?? readVrmRendererForceWebGlOverride(),
            createWebGpuRenderer: params.createWebGpuRenderer,
            onRendererLossStateChange: (state) => {
                if (this.disposed) return;
                if (state.status === "failed") {
                    this.sceneState = "error";
                    this.sceneError = new Error(state.message ?? "Renderer device lost");
                    this.params.onSceneError?.(this.sceneError);
                } else if (state.status === "restored") {
                    this.sceneState = "ready";
                    this.sceneError = undefined;
                    this.params.onSceneReady?.(state.backend);
                }
            },
        });
        this.scene.start();
        this.readyPromise = this.scene.ready.then(
            () => {
                if (this.disposed) return;
                this.sceneState = "ready";
                this.params.onSceneReady?.(this.scene.actualBackend);
            },
            (error: unknown) => {
                if (this.disposed) return;
                this.sceneState = "error";
                this.sceneError = error;
                this.params.onSceneError?.(error);
                throw error;
            },
        );
        // 再生待ち以外の経路でも未処理の拒否を残さない。
        void this.readyPromise.catch(() => undefined);
        // この独立ページのモデルだけをシーンと診断へ接続する。保存は行わない。
        this.poseSettings.subscribe((config) => {
            this.scene.setSincroPoseRetargetConfig(config);
            diagnostics.setSincroPoseRetargetConfig(config);
        });
        diagnostics.setSincroPoseRetargetConfigEditCallback((config) => {
            this.poseSettings.applyConfig(config);
        });
        this.poseSettings.applyConfig(params.initialRetargetConfig);
    }

    /** 描画器と初回VRMモデルの準備完了を待つPromiseを返す。 */
    get ready(): Promise<void> {
        return this.readyPromise;
    }

    /** 描画器とVRMモデルの準備が完了して単発描画を受け入れられるかを返す。 */
    isReady(): boolean {
        return this.sceneState === "ready";
    }

    /** 初期化失敗時のエラーを返す。正常・準備中は undefined。 */
    getSceneError(): unknown {
        return this.sceneError;
    }

    /** 実際に採用された描画バックエンド種別を返す。 */
    getActualBackend(): VrmRenderBackendKind {
        return this.scene.actualBackend;
    }

    /** 描画デバイス喪失後に描画器だけの復旧を再試行する。 */
    retryRendererRecovery(): Promise<boolean> {
        return this.scene.retryRendererRecovery();
    }

    /** 通常ページと同じ規則で正規化し、描画・診断・フォームへ同じ現在値を渡す。 */
    setSincroPoseRetargetConfig(config: Partial<SincroPoseRetargetConfig>): SincroPoseTuningConfig {
        this.poseSettings.applyConfig(config);
        return this.poseSettings.getConfig();
    }

    /** 明示された再生時刻を現在時刻へ置き換えずに1フレーム描画する。 */
    renderOnce(mediaTimeMs: number): void {
        if (this.disposed) return;
        this.scene.renderOnce(mediaTimeMs);
    }

    getAvatarMotionProfile(): ReturnType<VRMScene["getAvatarMotionProfile"]> {
        return this.scene.getAvatarMotionProfile();
    }

    /** オーバーレイとスナップショット更新のRAFループを重複させずに開始する。 */
    startRenderLoop(): void {
        if (this.disposed || this.overlayLoopRunning) return;
        this.overlayLoopRunning = true;
        this.scheduleOverlayFrame();
    }

    /** オーバーレイRAFとVRMシーンの描画資源を回収する。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.overlayLoopRunning = false;
        if (this.overlayRafId !== undefined) {
            window.cancelAnimationFrame(this.overlayRafId);
            this.overlayRafId = undefined;
        }
        this.scene.dispose();
    }

    markSnapshotRendered(): void {
        this.lastSnapshotRenderedAtMs = performance.now();
    }

    renderMetrics(frameCapture: MotionDebugFrameCapture): MotionDebugRenderMetrics {
        return {
            renderFps: this.renderFps,
            lastFrameCapturedAtMs: frameCapture.lastFrameCapturedAtMs(),
            backend: this.scene.actualBackend,
        };
    }

    private scheduleOverlayFrame(): void {
        if (this.disposed || !this.overlayLoopRunning) return;
        this.overlayRafId = window.requestAnimationFrame(() => {
            this.overlayRafId = undefined;
            if (this.disposed || !this.overlayLoopRunning) return;
            this.scheduleOverlayFrame();
            this.updateRenderFps();
            this.params.overlayRenderer.render(
                this.params.getLatestPoseSnapshot(),
                this.params.video,
            );
            if (performance.now() - this.lastSnapshotRenderedAtMs >= SNAPSHOT_RENDER_INTERVAL_MS) {
                this.params.renderSnapshot();
            }
        });
    }

    private updateRenderFps(): void {
        this.renderFrames += 1;
        const nowMs = performance.now();
        const elapsedMs = nowMs - this.renderFpsStartedAtMs;
        if (elapsedMs < 500) {
            return;
        }
        this.renderFps = (this.renderFrames * 1000) / elapsedMs;
        this.renderFrames = 0;
        this.renderFpsStartedAtMs = nowMs;
    }
}
