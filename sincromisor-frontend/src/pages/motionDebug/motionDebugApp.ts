/**
 * motion-debug page の developer-facing facade と window API 実装を束ねる app controller。
 * camera / fixture / replay / recording / scene runtime の cleanup 順序を調停し、tracker runtime や Worker の内部責務は持たない。
 */
import { CharacterBehaviorState } from "../../character/behavior/characterBehaviorState";
import { createMotionDebugPhase7Snapshot } from "../../character/motionEvaluation/motionDebugPhase7Snapshot";
import type {
    MotionDebugRecorderConfig,
    MotionDebugRecorderResult,
    MotionDebugRecorderState,
} from "../../character/motionEvaluation/motionDebugRecorder";
import type { MotionMetricConfig } from "../../character/motionEvaluation/motionMetrics";
import type { MotionReplayPlayer } from "../../character/motionEvaluation/motionReplayPlayer";
import {
    DEFAULT_SINCRO_POSE_RETARGET_CONFIG,
    type SincroPoseRetargetConfig,
} from "../../character/retargeting/sincroPoseRetargeter";
import { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import { frontendLogger } from "../../shared/logging/appLogger";
import { formatError, requireElement } from "./dom";
import {
    MotionDebugCameraRuntime,
    type MotionDebugCameraRuntimeStart,
} from "./motionDebugCameraRuntime";
import { createMotionDebugCanonicalReliabilityInput } from "./motionDebugCanonicalState";
import { MotionDebugControls } from "./motionDebugControls";
import { MotionDebugFrameCapture } from "./motionDebugFrameCapture";
import { MotionDebugMetricsRuntime } from "./motionDebugMetricsRuntime";
import { createMotionDebugLiveFinalPoseSnapshot } from "./motionDebugPhase6Snapshots";
import { MotionDebugRecordingController } from "./motionDebugRecordingController";
import { MotionDebugReplayRuntime } from "./motionDebugReplayRuntime";
import { MotionDebugSceneRuntime } from "./motionDebugSceneRuntime";
import { MotionDebugTrackerBridge } from "./motionDebugTrackerBridge";
import { createMotionDebugViewerSnapshot } from "./motionDebugViewerModel";
import { getMotionDebugVrmUrl } from "./motionDebugVrmUrl";
import { installMotionDebugWindowApi } from "./motionDebugWindowApi";
import { MotionDebugPoseOverlayRenderer } from "./poseOverlayRenderer";
import type {
    MotionDebugApi,
    MotionDebugLayerKey,
    MotionDebugOptimizationCandidateApiResult,
    MotionDebugQaRegressionApiResult,
    MotionDebugQaRegressionConfig,
    MotionDebugRecordingDownloadResult,
    MotionDebugReplayFrameResult,
    MotionDebugReplayLoadResult,
    MotionDebugReplayMetricsResult,
    MotionDebugReplayState,
    MotionDebugRetargetUiConfig,
    MotionDebugSnapshot,
    MotionDebugStartCameraOptions,
    MotionDebugStatus,
    MotionDebugViewerMode,
} from "./types";

const DEFAULT_WAIT_FOR_POSE_TIMEOUT_MS = 10000;

// motion-debug page は DOM、camera source、recording、replay、developer window API を所有する。
// RTC / chat / backend contract は所有せず、本番通信契約に影響しない開発者向け境界に閉じる。
export class MotionDebugApp implements MotionDebugApi {
    // reason: structure-threshold-exception developer window API facade keeps existing public method surface while delegating runtime ownership.
    private readonly video = requireElement("motionDebugCameraVideo", HTMLVideoElement);
    private readonly overlayCanvas = requireElement("motionDebugPoseOverlay", HTMLCanvasElement);
    private readonly debugConsole = DebugConsoleManager.getManager();
    private readonly behaviorState = CharacterBehaviorState.getManager();
    private readonly camera = new MotionDebugCameraRuntime(this.video);
    private readonly overlayRenderer = new MotionDebugPoseOverlayRenderer(this.overlayCanvas);
    private readonly frameCapture = new MotionDebugFrameCapture();
    private readonly controls: MotionDebugControls;
    private readonly recording: MotionDebugRecordingController;
    private readonly tracker: MotionDebugTrackerBridge;
    private readonly scene: MotionDebugSceneRuntime;
    private readonly replayRuntime: MotionDebugReplayRuntime;
    private readonly metricsRuntime: MotionDebugMetricsRuntime;
    private readonly replay: MotionReplayPlayer<MotionDebugSnapshot>;
    private status: MotionDebugStatus = "idle";
    // 入力の取得、追跡の初期化、再生読込の途中で停止・切替を受け付ける。
    private pendingInput?: { source: "live" | "replay"; controller: AbortController };
    private message = "待機中";
    private viewerMode: MotionDebugViewerMode = "live";
    private selectedLayer: MotionDebugLayerKey = "poseSnapshot";
    private viewerModePinned = false;
    private retargetConfig: MotionDebugRetargetUiConfig = {
        armIkMode: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.armIkMode,
        armIkStrength: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.armIkStrength,
        armIkTargetScale: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.armIkTargetScale,
        smoothingMs: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.smoothingMs,
        minConfidence: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.minConfidence,
    };

    constructor() {
        const vrmStage = requireElement("motionDebugVrmStage", HTMLDivElement);
        const characterRoot = requireElement("sincroCharacterBox", HTMLDivElement);
        const characterControlLayer = requireElement("sincroCharacterControlLayer", HTMLDivElement);
        this.controls = this.createControls();
        this.recording = this.createRecordingController();
        this.tracker = new MotionDebugTrackerBridge({
            video: this.video,
            camera: this.camera,
            behaviorState: this.behaviorState,
            debugConsole: this.debugConsole,
            overlayRenderer: this.overlayRenderer,
            recording: this.recording,
            getAvatarMotionProfile: () => this.scene.getAvatarMotionProfile(),
            onLiveFrame: ({ state, postProcessing }) => {
                this.replayRuntime.setCanonicalState(state.canonical);
                this.replayRuntime.setCanonicalReliabilityInput(
                    createMotionDebugCanonicalReliabilityInput(state.reliability),
                );
                this.replayRuntime.setTemporalState(state.temporal);
                this.replayRuntime.setIntentState(state.intent);
                this.replayRuntime.setPostProcessingState(postProcessing);
            },
            onError: (error) => {
                this.handleError(error);
            },
        });
        vrmStage.dataset.renderState = "pending";
        this.scene = new MotionDebugSceneRuntime({
            characterRoot,
            characterControlLayer,
            vrmUrl: getMotionDebugVrmUrl(),
            initialRetargetConfig: this.retargetConfig,
            video: this.video,
            overlayRenderer: this.overlayRenderer,
            getLatestPoseSnapshot: () => this.tracker.snapshotState().pose,
            renderSnapshot: () => {
                this.renderSnapshot();
            },
            onSceneReady: (backend) => {
                vrmStage.dataset.renderState = "ready";
                vrmStage.dataset.renderBackend = backend;
                this.renderSnapshot();
            },
            onSceneError: (error) => {
                vrmStage.dataset.renderState = "error";
                this.handleError(error);
            },
        });
        this.replayRuntime = new MotionDebugReplayRuntime({
            tracker: this.tracker,
            behaviorState: this.behaviorState,
            debugConsole: this.debugConsole,
            scene: this.scene,
            getSnapshot: () => this.getSnapshot(),
            setStatus: (status, message) => {
                this.setStatus(status, message);
            },
            stopActiveRuntime: (reason) => {
                this.stopActiveRuntime(reason);
            },
            setAutoViewerMode: (mode) => {
                this.setAutoViewerMode(mode);
            },
            renderSnapshot: () => {
                this.renderSnapshot();
            },
        });
        this.replay = this.replayRuntime.player;
        this.metricsRuntime = this.createMetricsRuntime(this.replayRuntime);
        this.scene.startRenderLoop();
        this.behaviorState.setTalkMode("sincro");
        installMotionDebugWindowApi(this);
        this.setStatus("idle", "待機中");
        vrmStage.dataset.ready = "true";
        this.controls.syncConfig(this.retargetConfig);
        this.controls.renderRecordingState(this.recording.getState());
        window.addEventListener("beforeunload", () => {
            this.stopActiveRuntime("motion_debug_page_unload");
            this.scene.dispose();
        });
    }

    /** 実カメラへの切替を開始し、中断された場合は現在の画面状態を返す。 */
    startCamera(options?: MotionDebugStartCameraOptions): Promise<MotionDebugSnapshot> {
        return this.startInput("motion_debug_camera_restarting", "カメラ起動中", () =>
            this.camera.requestCamera(options),
        );
    }

    /** カメラ・動画の取得待ちを含む入力を停止し、後着結果を無効にする。 */
    stopCamera(): void {
        this.stopActiveRuntime("motion_debug_stopped");
        this.setAutoViewerMode("live");
        this.setStatus("stopped", "停止中");
        this.renderSnapshot();
    }

    setRetargetConfig(config: Partial<SincroPoseRetargetConfig>): MotionDebugSnapshot {
        this.retargetConfig = {
            ...this.retargetConfig,
            ...this.controls.pickRetargetConfig(config, this.retargetConfig),
        };
        this.retargetConfig = this.scene.setSincroPoseRetargetConfig(this.retargetConfig);
        this.controls.syncConfig(this.retargetConfig);
        this.renderSnapshot();
        return this.getSnapshot();
    }

    getSnapshot(): MotionDebugSnapshot {
        const debugSnapshot = this.debugConsole.getSnapshot().sincroMotion;
        const trackerState = this.tracker.snapshotState();
        const replayState = this.replayRuntime.snapshotState();
        const liveSnapshot: Omit<MotionDebugSnapshot, "viewer"> = {
            status: this.status,
            message: this.message,
            camera: this.camera.state(),
            recording: this.recording.getState(),
            pose: trackerState.pose,
            hand: trackerState.hand,
            reliability: trackerState.reliability,
            canonical: replayState.canonical,
            temporal: replayState.temporal,
            intent: replayState.intent,
            postProcessing: replayState.postProcessing,
            canonicalReliabilityInput: replayState.canonicalReliabilityInput,
            tracker: trackerState.tracker,
            poseRetarget: debugSnapshot.poseRetarget,
            poseRetargetRuntime: debugSnapshot.poseRetargetRuntime,
            phase7: this.createLivePhase7Snapshot(),
            finalPose: createMotionDebugLiveFinalPoseSnapshot(debugSnapshot.poseRetargetRuntime),
            render: this.scene.renderMetrics(this.frameCapture),
        };
        return {
            ...liveSnapshot,
            viewer: createMotionDebugViewerSnapshot({
                mode: this.viewerMode,
                selectedLayer: this.selectedLayer,
                liveSnapshot,
                replayState: this.replay.getReplayState(),
                replayManifest: this.replay.replayManifest(),
                replayFrame: this.replay.replayFrame(),
                metrics: this.metricsRuntime.getLatestMetricSummary(),
            }),
        };
    }

    captureFrame(): string {
        return this.frameCapture.capture(this.video, this.overlayCanvas);
    }

    waitForPoseDetected(
        timeoutMs: number = DEFAULT_WAIT_FOR_POSE_TIMEOUT_MS,
    ): Promise<MotionDebugSnapshot> {
        const startedAtMs = performance.now();
        return new Promise((resolve, reject) => {
            const wait = () => {
                if (this.tracker.snapshotState().pose.detected) {
                    resolve(this.getSnapshot());
                    return;
                }
                if (performance.now() - startedAtMs >= timeoutMs) {
                    reject(new Error(`Pose was not detected within ${timeoutMs}ms.`));
                    return;
                }
                window.setTimeout(wait, 80);
            };
            wait();
        });
    }

    /** 固定動画へ切り替える。停止や別入力への切替で動画の読込も中断する。 */
    loadVideoFixture(url: string): Promise<MotionDebugSnapshot> {
        return this.startInput(
            "motion_debug_fixture_restarting",
            "動画 fixture 読み込み中",
            (signal) => this.camera.requestFixture(url, signal),
        );
    }

    startRecording(config?: Partial<MotionDebugRecorderConfig>): MotionDebugRecorderResult {
        const result = this.recording.start(config);
        if (result.ok) {
            this.setAutoViewerMode("recording");
        }
        this.renderSnapshot();
        return result;
    }

    stopRecording(): MotionDebugRecorderResult {
        const result = this.recording.stop("user");

        this.renderSnapshot();
        return result;
    }

    async downloadRecording(options?: {
        compression?: MotionDebugRecorderConfig["compression"];
    }): Promise<MotionDebugRecordingDownloadResult> {
        // recording download は browser File/Blob 境界だけを扱い、replay log schema は変更しない。
        const result = await this.recording.download(options);
        this.controls.renderRecordingDownload(result);
        this.renderSnapshot();
        return result;
    }

    getRecordingState(): MotionDebugRecorderState {
        return this.recording.getState();
    }

    /** 再生ログを読み込む間も後続操作を受理し、古い読込結果による画面切替を防ぐ。 */
    async loadRecording(fileOrText: File | string): Promise<MotionDebugReplayLoadResult> {
        this.stopActiveRuntime("motion_debug_replay_loading");
        const request = new AbortController();
        this.pendingInput = { source: "replay", controller: request };
        this.setStatus("loading", "再生ログ読み込み中");
        try {
            return await this.replayRuntime.loadRecording(fileOrText, request.signal);
        } catch (error) {
            if (!request.signal.aborted) this.handleError(error);
            throw error;
        } finally {
            if (this.pendingInput?.controller === request) this.pendingInput = undefined;
        }
    }

    startReplay(options: {
        mode: NonNullable<MotionDebugReplayState["mode"]>;
        autoplay?: boolean;
        /** 保存済み下流値を使わず、選択した入力段階から本番処理を再計算する。 */
        recompute?: boolean;
    }): MotionDebugReplayFrameResult {
        return this.replayRuntime.startReplay(options);
    }

    stepReplay(frameIndex: number): MotionDebugReplayFrameResult {
        if (this.pendingInput || this.camera.getCameraSource() !== "none") {
            this.stopActiveRuntime("motion_debug_replay_stepped");
        }
        return this.replayRuntime.stepReplay(frameIndex);
    }

    /** 再生ログの読み込み待ちを取り消す。ライブ入力の状態は維持する。 */
    stopReplay(): MotionDebugReplayState {
        if (this.pendingInput?.source === "live" || this.camera.getCameraSource() !== "none") {
            return this.replayRuntime.getReplayState();
        }
        if (this.pendingInput?.source === "replay") {
            this.stopActiveRuntime("motion_debug_replay_stopped");
        }
        return this.replayRuntime.stopReplay();
    }

    getReplayState(): MotionDebugReplayState {
        return this.replayRuntime.getReplayState();
    }

    calculateReplayMetrics(config: MotionMetricConfig): MotionDebugReplayMetricsResult {
        return this.resolveMetricsRuntime().calculateReplayMetrics(config);
    }

    runQaRegression(
        config: MotionDebugQaRegressionConfig,
    ): Promise<MotionDebugQaRegressionApiResult> {
        return this.resolveMetricsRuntime().runQaRegression(config);
    }

    analyzeOptimizationCandidates(
        config: MotionDebugQaRegressionConfig,
    ): Promise<MotionDebugOptimizationCandidateApiResult> {
        return this.resolveMetricsRuntime().analyzeOptimizationCandidates(config);
    }

    private createControls(): MotionDebugControls {
        return new MotionDebugControls({
            onStart: () => {
                // 開始処理自身が現在の要求に限って失敗を表示する。
                void this.startCamera().catch(() => {});
            },
            onStop: () => {
                this.stopCamera();
            },
            onCapture: () => {
                this.handleCaptureButton();
            },
            onRecordStart: () => {
                this.startRecording();
            },
            onRecordStop: () => {
                this.stopRecording();
            },
            onRecordDownload: () => {
                this.downloadRecording().catch((error) => {
                    this.handleError(error);
                });
            },
            onRetargetConfigChange: (config) => {
                this.setRetargetConfig(config);
            },
            onViewerModeChange: (mode) => {
                this.viewerMode = mode;
                this.viewerModePinned = true;
                this.renderSnapshot();
            },
            onViewerLayerChange: (layer) => {
                this.selectedLayer = layer;
                this.renderSnapshot();
            },
        });
    }

    /** 録画には保存に必要な環境だけを渡し、計算結果は追跡接続から受け取る。 */
    private createRecordingController(): MotionDebugRecordingController {
        return new MotionDebugRecordingController({
            video: this.video,
            getActiveStream: () => this.camera.getActiveStream(),
            getCameraSource: () => this.camera.getCameraSource(),
            getActiveFixtureUrl: () => this.camera.getActiveFixtureUrl(),
            getRetargetConfig: () => this.retargetConfig,
            getTrackerStats: () => this.tracker.snapshotState().tracker,
            getDebugSnapshot: () => this.debugConsole.getSnapshot().sincroMotion,
            getAvatarMotionProfile: () => this.scene.getAvatarMotionProfile(),
            getActivePerformanceProfile: () => this.camera.currentPerformanceProfile(),
            getVrmUrl: () => getMotionDebugVrmUrl(),
            onStateChange: (state) => {
                this.controls.renderRecordingState(state);
            },
        });
    }

    private createMetricsRuntime(
        replay: Pick<
            MotionDebugReplayRuntime,
            "player" | "replayManifest" | "replayFrames" | "createReplayLogText"
        >,
    ): MotionDebugMetricsRuntime {
        return new MotionDebugMetricsRuntime({
            replay,
            setAutoViewerMode: (mode) => {
                this.setAutoViewerMode(mode);
            },
            renderSnapshot: () => {
                this.renderSnapshot();
            },
        });
    }

    private resolveMetricsRuntime(): MotionDebugMetricsRuntime {
        if (this.metricsRuntime instanceof MotionDebugMetricsRuntime) {
            return this.metricsRuntime;
        }
        return this.createMetricsRuntime({
            player: this.replay,
            replayManifest: () => this.replay.replayManifest(),
            replayFrames: () => this.replay.replayFrames(),
            createReplayLogText: (manifest) =>
                [
                    JSON.stringify({ recordType: "manifest", manifest }),
                    ...this.replay
                        .replayFrames()
                        .map((frame) => JSON.stringify({ recordType: "frame", frame })),
                ].join("\n"),
        });
    }

    /** 入力を所有する前後で取消しを確認し、古い成功・失敗を画面へ反映しない。 */
    private async startInput(
        reason: string,
        message: string,
        acquire: (signal: AbortSignal) => Promise<MotionDebugCameraRuntimeStart>,
    ): Promise<MotionDebugSnapshot> {
        this.stopActiveRuntime(reason);
        const request = new AbortController();
        this.pendingInput = { source: "live", controller: request };
        this.setStatus("loading", message);
        try {
            const input = await acquire(request.signal);
            if (request.signal.aborted) {
                this.camera.release(input);
            } else {
                await this.startRuntimeWithStream(input, request.signal);
            }
        } catch (error) {
            if (!request.signal.aborted) {
                this.stopActiveRuntime("motion_debug_start_failed");
                this.handleError(error);
                throw error;
            }
        } finally {
            if (this.pendingInput?.controller === request) this.pendingInput = undefined;
        }
        return this.getSnapshot();
    }

    /** 追跡の初期化と映像再生は別の非同期段階なので、それぞれの完了後に取消しを確認する。 */
    private async startRuntimeWithStream(
        input: MotionDebugCameraRuntimeStart,
        signal: AbortSignal,
    ): Promise<void> {
        const track = this.camera.activate(input);
        this.behaviorState.setTalkMode("sincro");
        this.behaviorState.setFaceMotionTrackingEnabled(true);
        this.behaviorState.setPoseMotionTrackingEnabled(true);
        await this.tracker.start(track, input.performanceProfile);
        if (signal.aborted) return;
        await this.video.play();
        if (signal.aborted) return;
        this.setStatus("running", input.source === "camera" ? "カメラ実行中" : "fixture 実行中");
    }

    /** 取得待ちも無効化してから、採用済み入力と推定履歴を解放する。 */
    private stopActiveRuntime(reason: string): void {
        this.pendingInput?.controller.abort();
        this.pendingInput = undefined;
        this.replayRuntime.clearTimer();
        if (this.recording.getState().status === "recording") {
            this.recording.stop("source_stopped");
        }
        this.tracker.stop(reason);
        this.camera.stop();
        this.replayRuntime.resetCanonicalState();
        this.tracker.resetReliabilityState();
        this.replayRuntime.resetTemporalState();
        this.behaviorState.setFaceMotionTrackingEnabled(false);
        this.behaviorState.setPoseMotionTrackingEnabled(false);
        this.behaviorState.applySincroMotionPipelineState(undefined);
        this.controls.setStatus(this.status, this.message);
    }

    private createLivePhase7Snapshot(): ReturnType<typeof createMotionDebugPhase7Snapshot> {
        return createMotionDebugPhase7Snapshot({
            profile: this.scene.getAvatarMotionProfile(),
            activeCanonicalCalibration: this.replayRuntime.latestValidCanonical()?.calibration,
        });
    }

    private handleCaptureButton(): void {
        const dataUrl = this.captureFrame();
        this.controls.renderCapture(dataUrl, this.frameCapture.lastFrameCapturedAtMs());
        this.renderSnapshot();
    }

    private handleError(error: unknown): void {
        const message = formatError(error);
        this.behaviorState.setErrorSource("motionDebug", message);
        this.setStatus("error", message);
        frontendLogger.error("Motion debug operation failed.", { error });
    }

    private setStatus(status: MotionDebugStatus, message: string): void {
        this.status = status;
        this.message = message;
        this.controls.setStatus(status, message);
        this.renderSnapshot();
    }

    private setAutoViewerMode(mode: MotionDebugViewerMode): void {
        if (this.viewerModePinned) {
            return;
        }
        this.viewerMode = mode;
    }

    private renderSnapshot(): void {
        this.scene.markSnapshotRendered();
        this.controls.renderRecordingState(this.recording.getState());
        this.controls.renderSnapshot(this.getSnapshot());
    }
}
