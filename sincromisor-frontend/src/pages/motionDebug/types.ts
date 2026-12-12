// reason: structure-threshold-exception 既存のmotion-debug公開API型を一箇所に保ち、再計算指定だけを追加する。実装責務は含まない。
/**
 * motion-debug page、viewer、window API、snapshot layer の developer-visible 型を定義する。
 * 公開 API は手動調整と Playwright 検証用であり、raw MediaPipe result、VRM instance、browser permission object を保存 contract に含めない。
 */
import type {
    CanonicalUpperBodyState,
    CanonicalUpperBodyStateParseError,
} from "../../character/canonical/canonicalUpperBodyState";
import type {
    MotionDebugFinalPoseParseResult,
    MotionDebugFinalPoseSnapshot,
    MotionDebugPhase6SolverParseResult,
    MotionDebugPhase6SolverSnapshot,
} from "../../character/motionEvaluation/motionDebugPhase6Snapshot";
import type {
    MotionDebugPhase7Snapshot,
    MotionDebugPhase7SnapshotParseResult,
} from "../../character/motionEvaluation/motionDebugPhase7Snapshot";
import type {
    MotionDebugPhase9SemanticSnapshot,
    MotionDebugPhase9SnapshotParseResult,
} from "../../character/motionEvaluation/motionDebugPhase9Snapshot";
import type {
    MotionDebugRecorderConfig,
    MotionDebugRecorderResult,
    MotionDebugRecorderState,
} from "../../character/motionEvaluation/motionDebugRecorder";
import type {
    MotionMetricComparison,
    MotionMetricConfig,
    MotionMetricKey,
    MotionMetricSummary,
    MotionP0FixtureId,
} from "../../character/motionEvaluation/motionMetrics";
import type {
    MotionQaRegressionConfig,
    MotionQaRegressionResult,
} from "../../character/motionEvaluation/motionQaRegression";
import type {
    MotionReplayFrameResult,
    MotionReplayLoadResult,
    MotionReplayMode,
    MotionReplayState,
} from "../../character/motionEvaluation/motionReplayPlayer";
import type {
    MotionIntentParseResult,
    MotionIntentState,
} from "../../character/motionIntent/motionIntentState";
import type { MotionOptimizationCandidateReport } from "../../character/motionPostProcessing/motionOptimizationCandidateReport";
import type {
    MotionPostProcessingParseResult,
    MotionPostProcessingResult,
} from "../../character/motionPostProcessing/motionPostProcessingState";
import type {
    ReliabilityMap,
    ReliabilityMapParseResult,
} from "../../character/reliability/reliabilityMap";
import type { SincroPoseRetargetConfig } from "../../character/retargeting/sincroPoseRetargeter";
import type { VrmRenderBackendKind } from "../../character/scene/vrmRenderMetricsStats";
import type {
    TemporalUpperBodyState,
    TemporalUpperBodyStateParseResult,
} from "../../character/temporal/temporalUpperBodyState";
import type { DebugConsoleSnapshot } from "../../features/debug/model/debugConsoleManager";
import type { SincroHandMotionSnapshot } from "../../features/gaze/handTracking/sincroHandMotionSnapshot";
import type {
    SincroPoseMotionSnapshot,
    SincroPoseTargetPointSnapshot,
} from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import type { CameraQualityScore } from "../../features/gaze/trackingRuntime/cameraQualityScore";
import type { SincroTrackerWorkerStats } from "../../features/gaze/trackingRuntime/sincroTrackerWorkerTypes";
import type { TrackerRuntimePerformanceProfile } from "../../features/gaze/trackingRuntime/trackerRuntimePerformanceProfile";
import type { TrackerVideoFrameTiming } from "../../features/gaze/trackingRuntime/trackerRuntimeTypes";

export type MotionDebugStatus = "idle" | "loading" | "running" | "stopped" | "error";

export type MotionDebugCameraState = {
    source: "none" | "camera" | "fixture";
    width: number;
    height: number;
    readyState: number;
    performanceProfile: TrackerRuntimePerformanceProfile;
    frameTiming?: TrackerVideoFrameTiming;
    quality?: CameraQualityScore;
};

export type MotionDebugRenderMetrics = {
    renderFps: number;
    lastFrameCapturedAtMs?: number;
    backend?: VrmRenderBackendKind;
};

export type CanonicalLayerParseError = {
    parseStatus: "invalid";
    errors: CanonicalUpperBodyStateParseError[];
    raw: unknown;
};

export type ReliabilityLayerParseError = {
    parseStatus: "invalid";
    errors: Extract<ReliabilityMapParseResult, { ok: false }>["errors"];
    raw: unknown;
};

export type TemporalLayerParseError = {
    parseStatus: "invalid";
    errors: Extract<TemporalUpperBodyStateParseResult, { ok: false }>["errors"];
    raw: unknown;
};

export type MotionIntentLayerParseError = {
    parseStatus: "invalid";
    errors: Extract<MotionIntentParseResult, { ok: false }>["errors"];
    raw: unknown;
};

export type MotionPostProcessingLayerParseError = {
    parseStatus: "invalid";
    errors: Extract<MotionPostProcessingParseResult, { ok: false }>["errors"];
    raw: unknown;
};

export type MotionDebugSnapshotIntentParseError = {
    parseStatus: "invalid";
    errors: unknown;
};

export type SolverLayerParseError = {
    parseStatus: "invalid";
    errors:
        | Extract<MotionDebugPhase6SolverParseResult, { ok: false }>["errors"]
        | Extract<MotionDebugPhase7SnapshotParseResult, { ok: false }>["errors"]
        | Extract<MotionDebugPhase9SnapshotParseResult, { ok: false }>["errors"];
    raw: unknown;
};

export type SolverSubLayerValue =
    | {
          status: "available";
          value:
              | MotionDebugPhase6SolverSnapshot
              | MotionDebugPhase7Snapshot
              | MotionDebugPhase9SemanticSnapshot;
      }
    | { status: "not_recorded" }
    | { status: "invalid"; value: SolverLayerParseError };

export type SolverLayerValue = {
    phase6: SolverSubLayerValue;
    phase7: SolverSubLayerValue;
    phase9: SolverSubLayerValue;
};

export type FinalPoseLayerParseError = {
    parseStatus: "invalid";
    errors: Extract<MotionDebugFinalPoseParseResult, { ok: false }>["errors"];
    raw: unknown;
};

export type MotionDebugViewerMode = "live" | "recording" | "replay" | "metrics";

export type MotionDebugLayerKey =
    | "camera"
    | "mediapipe"
    | "poseSnapshot"
    | "reliability"
    | "canonical"
    | "temporal"
    | "intent"
    | "postProcessing"
    | "solver"
    | "finalPose"
    | "applied"
    | "metrics";

export type MotionDebugLayerStatus =
    | "available"
    | "not_recorded"
    | "not_implemented"
    | "not_calculated"
    | "invalid";

export type MotionDebugLayerSnapshot = {
    status: MotionDebugLayerStatus;
    label: string;
    value?: unknown;
};

export type MotionDebugViewerSnapshot = {
    mode: MotionDebugViewerMode;
    selectedLayer: MotionDebugLayerKey;
    layers: Record<MotionDebugLayerKey, MotionDebugLayerSnapshot>;
    recording?: Pick<
        MotionDebugRecorderState,
        "status" | "frameCount" | "durationMs" | "compression" | "compressionFallbackReason"
    > & {
        scrubbedCameraSettings?: boolean;
    };
    replay?: Pick<
        MotionReplayState,
        "status" | "mode" | "frameCount" | "currentFrameIndex" | "lastResult"
    >;
    metrics?: MotionMetricSummary;
    metricComparison?: Partial<Record<MotionMetricKey, MotionMetricComparison>>;
};

export type MotionDebugCanonicalReliabilityInput = {
    schemaVersion: ReliabilityMap["schemaVersion"];
    mediaTimeMs: number;
    leftArm: {
        partWeight: number;
        minJointWeight: number;
    };
    rightArm: {
        partWeight: number;
        minJointWeight: number;
    };
};

export type MotionDebugSnapshot = {
    status: MotionDebugStatus;
    message: string;
    camera: MotionDebugCameraState;
    recording: MotionDebugRecorderState;
    pose: SincroPoseMotionSnapshot;
    hand?: SincroHandMotionSnapshot;
    reliability?: ReliabilityMap | ReliabilityLayerParseError;
    canonical?: CanonicalUpperBodyState | CanonicalLayerParseError;
    temporal?: TemporalUpperBodyState | TemporalLayerParseError;
    intent?: MotionIntentState | MotionDebugSnapshotIntentParseError;
    postProcessing?: MotionPostProcessingResult | MotionPostProcessingLayerParseError;
    canonicalReliabilityInput?: MotionDebugCanonicalReliabilityInput;
    tracker: SincroTrackerWorkerStats;
    poseRetarget: DebugConsoleSnapshot["sincroMotion"]["poseRetarget"];
    poseRetargetRuntime: DebugConsoleSnapshot["sincroMotion"]["poseRetargetRuntime"];
    phase7?: MotionDebugPhase7Snapshot;
    finalPose?: MotionDebugFinalPoseSnapshot;
    render: MotionDebugRenderMetrics;
    viewer?: MotionDebugViewerSnapshot;
};

export type MotionDebugRecordingDownloadResult =
    | {
          ok: true;
          fileName: string;
          mimeType: string;
          byteLength: number;
          state: MotionDebugRecorderState;
      }
    | {
          ok: false;
          code: "not_stopped" | "no_frames" | "export_failed";
          message: string;
          state: MotionDebugRecorderState;
      };

export type MotionDebugReplayFrameResult =
    | MotionReplayFrameResult<MotionDebugSnapshot>
    | {
          ok: false;
          mode: MotionReplayMode;
          frameIndex?: number;
          code: "renderer_not_ready" | "renderer_init_failed";
          message: string;
      };
export type MotionDebugReplayLoadResult = MotionReplayLoadResult<MotionDebugSnapshot>;
export type MotionDebugReplayState = MotionReplayState<MotionDebugSnapshot>;
export type MotionDebugReplayMetricsResult =
    | { ok: true; summary: MotionMetricSummary }
    | { ok: false; code: "no_recording_loaded"; message: string };

export type MotionDebugQaRegressionConfig = MotionQaRegressionConfig & {
    fixtureId?: MotionP0FixtureId;
};

export type MotionDebugQaRegressionApiResult =
    | { ok: true; result: MotionQaRegressionResult }
    | {
          ok: false;
          code: "no_recording_loaded" | "fixture_id_required";
          message: string;
      };

export type MotionDebugOptimizationCandidateApiResult =
    | { ok: true; report: MotionOptimizationCandidateReport }
    | {
          ok: false;
          code: "no_recording_loaded" | "fixture_id_required";
          message: string;
      };

export type MotionDebugStartCameraOptions = {
    performanceProfileId?: string;
    performanceProfile?: TrackerRuntimePerformanceProfile;
};

export type MotionDebugApi = {
    startCamera: (options?: MotionDebugStartCameraOptions) => Promise<MotionDebugSnapshot>;
    stopCamera: () => void;
    setRetargetConfig: (config: Partial<SincroPoseRetargetConfig>) => MotionDebugSnapshot;
    getSnapshot: () => MotionDebugSnapshot;
    captureFrame: () => string;
    waitForPoseDetected: (timeoutMs?: number) => Promise<MotionDebugSnapshot>;
    loadVideoFixture: (url: string) => Promise<MotionDebugSnapshot>;
    startRecording: (config?: Partial<MotionDebugRecorderConfig>) => MotionDebugRecorderResult;
    stopRecording: () => MotionDebugRecorderResult;
    downloadRecording: (options?: {
        compression?: MotionDebugRecorderConfig["compression"];
    }) => Promise<MotionDebugRecordingDownloadResult>;
    getRecordingState: () => MotionDebugRecorderState;
    loadRecording: (fileOrText: File | string) => Promise<MotionDebugReplayLoadResult>;
    startReplay: (options: {
        mode: MotionReplayMode;
        autoplay?: boolean;
        /** 保存済み下流値を使わず、選択した入力段階から本番処理を再計算する。 */
        recompute?: boolean;
    }) => MotionDebugReplayFrameResult;
    stepReplay: (frameIndex: number) => MotionDebugReplayFrameResult;
    stopReplay: () => MotionDebugReplayState;
    getReplayState: () => MotionDebugReplayState;
    calculateReplayMetrics: (config: MotionMetricConfig) => MotionDebugReplayMetricsResult;
    runQaRegression: (
        config: MotionDebugQaRegressionConfig,
    ) => Promise<MotionDebugQaRegressionApiResult>;
    analyzeOptimizationCandidates: (
        config: MotionDebugQaRegressionConfig,
    ) => Promise<MotionDebugOptimizationCandidateApiResult>;
};

declare global {
    interface Window {
        __SINCRO_MOTION_DEBUG__?: MotionDebugApi;
    }
}

export type MotionDebugRetargetUiConfig = Pick<
    SincroPoseRetargetConfig,
    "armIkMode" | "armIkStrength" | "armIkTargetScale" | "smoothingMs" | "minConfidence"
>;

export type MotionDebugPoseTarget = {
    name: string;
    point: SincroPoseTargetPointSnapshot;
};
