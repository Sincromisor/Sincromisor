import { PoseLandmarker } from "@mediapipe/tasks-vision";
import {
    type MediaPipeDelegatePreference,
    MediaPipeModelSlot,
} from "../trackingRuntime/mediaPipeDelegate";
import {
    serializePoseLandmarkerResult,
    type TrackerRuntimeMediaPipeRawResult,
} from "../trackingRuntime/mediaPipeRawResultSerializer";
import { loadMediaPipeVisionFileset } from "../trackingRuntime/mediaPipeVisionFileset";
import {
    DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT,
    DEFAULT_SINCRO_POSE_LOWER_BODY_TARGET_SNAPSHOT,
    DEFAULT_SINCRO_POSE_MOTION_SNAPSHOT,
    type SincroPoseMotionSnapshot,
} from "./sincroPoseMotionSnapshot";
import {
    cloneSincroPoseLowerBodyTargets,
    cloneSincroPoseMotionSnapshot,
    createSincroPoseFallbackSnapshot,
} from "./sincroPoseMotionSnapshotClone";
import { normalizeSincroPoseLandmarkerResult } from "./sincroPoseTrackerNormalizer";

const POSE_LANDMARKER_MODEL_PATH = "/3rd_party/pose_landmarker_lite.task";

// PoseLandmarker の上半身ランドマークを、低振幅 retarget 用の内部 snapshot へ正規化する。
// ここでは高精度IKを狙わず、肩・上腕・前腕が暴れないことを優先して confidence gate を強めに置く。
export class SincroPoseTracker {
    private readonly landmarkerSlot = new MediaPipeModelSlot<PoseLandmarker>();
    private lastInferenceEndedAtMs?: number;
    private lastRawResult?: TrackerRuntimeMediaPipeRawResult["pose"];
    private consecutiveFailures = 0;
    private snapshot: SincroPoseMotionSnapshot = {
        ...DEFAULT_SINCRO_POSE_MOTION_SNAPSHOT,
        leftArm: { ...DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT },
        rightArm: { ...DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT },
        lowerBodyTargets: cloneSincroPoseLowerBodyTargets(
            DEFAULT_SINCRO_POSE_LOWER_BODY_TARGET_SNAPSHOT,
        ),
    };

    /**
     * PoseLandmarkerを要求delegateで初期化する。
     * 委譲先切替や `dispose()` と並行した旧世代初期化は完了時に自動 close して破棄する。
     */
    async initVision(delegatePreference: MediaPipeDelegatePreference = "auto"): Promise<void> {
        await this.landmarkerSlot.init(
            delegatePreference,
            async (delegate) => {
                const vision = await loadMediaPipeVisionFileset();
                return PoseLandmarker.createFromOptions(vision, {
                    baseOptions: {
                        modelAssetPath: POSE_LANDMARKER_MODEL_PATH,
                        delegate,
                    },
                    runningMode: "VIDEO",
                    numPoses: 1,
                    minPoseDetectionConfidence: 0.5,
                    minPosePresenceConfidence: 0.5,
                    minTrackingConfidence: 0.5,
                    outputSegmentationMasks: false,
                });
            },
            () => {
                this.snapshot = {
                    ...DEFAULT_SINCRO_POSE_MOTION_SNAPSHOT,
                    leftArm: { ...DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT },
                    rightArm: { ...DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT },
                    lowerBodyTargets: cloneSincroPoseLowerBodyTargets(
                        DEFAULT_SINCRO_POSE_LOWER_BODY_TARGET_SNAPSHOT,
                    ),
                    trackingEnabled: true,
                    lastUpdatedAtMs: performance.now(),
                };
            },
            () => {
                this.snapshot = createSincroPoseFallbackSnapshot({
                    reason: "PoseLandmarker の初期化に失敗しました。",
                    nowMs: performance.now(),
                    consecutiveFailures: this.consecutiveFailures,
                });
            },
        );
    }

    modelIsLoaded(): boolean {
        return this.landmarkerSlot.isLoaded();
    }

    detect(videoFrame: TexImageSource, timestampMs: number): SincroPoseMotionSnapshot {
        const poseLandmarker = this.landmarkerSlot.current;
        if (!poseLandmarker) {
            this.snapshot = createSincroPoseFallbackSnapshot({
                reason: "PoseLandmarker model is not loaded.",
                nowMs: timestampMs,
                consecutiveFailures: this.consecutiveFailures,
            });
            this.lastRawResult = undefined;
            return this.snapshot;
        }

        const inferenceStartedAtMs = performance.now();
        const result = poseLandmarker.detectForVideo(videoFrame, timestampMs);
        const inferenceEndedAtMs = performance.now();
        this.lastRawResult = serializePoseLandmarkerResult(result);
        const inferenceTimeMs = inferenceEndedAtMs - inferenceStartedAtMs;
        const inferenceFps =
            this.lastInferenceEndedAtMs === undefined
                ? 0
                : 1000 / Math.max(1, inferenceEndedAtMs - this.lastInferenceEndedAtMs);
        this.lastInferenceEndedAtMs = inferenceEndedAtMs;
        const normalized = normalizeSincroPoseLandmarkerResult({
            result,
            inferenceTimeMs,
            inferenceFps,
            nowMs: timestampMs,
            consecutiveFailures: this.consecutiveFailures,
        });
        this.consecutiveFailures = normalized.consecutiveFailures;
        this.snapshot = normalized.snapshot;
        return this.getSnapshot();
    }

    getLastRawResult(): TrackerRuntimeMediaPipeRawResult["pose"] | undefined {
        return this.lastRawResult;
    }

    getSnapshot(): SincroPoseMotionSnapshot {
        return cloneSincroPoseMotionSnapshot(this.snapshot);
    }

    stop(
        reason: string | undefined = undefined,
        nowMs: number = performance.now(),
    ): SincroPoseMotionSnapshot {
        this.snapshot = {
            ...DEFAULT_SINCRO_POSE_MOTION_SNAPSHOT,
            leftArm: { ...DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT },
            rightArm: { ...DEFAULT_SINCRO_POSE_ARM_MOTION_SNAPSHOT },
            lowerBodyTargets: cloneSincroPoseLowerBodyTargets(
                DEFAULT_SINCRO_POSE_LOWER_BODY_TARGET_SNAPSHOT,
            ),
            fallbackReason: reason,
            lastUpdatedAtMs: nowMs,
        };
        this.lastInferenceEndedAtMs = undefined;
        this.lastRawResult = undefined;
        this.consecutiveFailures = 0;
        return this.getSnapshot();
    }

    /** 保持中のPoseLandmarkerを解放し、進行中の初期化も無効化する。 */
    dispose(): void {
        this.landmarkerSlot.dispose();
        this.stop("PoseLandmarker disposed.");
    }
}
