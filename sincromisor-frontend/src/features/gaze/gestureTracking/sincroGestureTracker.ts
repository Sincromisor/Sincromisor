import { GestureRecognizer } from "@mediapipe/tasks-vision";
import type { SincroHandMotionSnapshot } from "../handTracking/sincroHandMotionSnapshot";
import {
    type MediaPipeDelegatePreference,
    MediaPipeModelSlot,
} from "../trackingRuntime/mediaPipeDelegate";
import {
    serializeGestureRecognizerResult,
    type TrackerRuntimeMediaPipeRawResult,
} from "../trackingRuntime/mediaPipeRawResultSerializer";
import { loadMediaPipeVisionFileset } from "../trackingRuntime/mediaPipeVisionFileset";
import {
    cloneSincroGestureMotionSnapshot,
    createSincroGestureFallbackSnapshot,
    type SincroGestureMotionSnapshot,
    type SincroGestureWarningCode,
    uniqueGestureWarnings,
} from "./sincroGestureMotionSnapshot";
import {
    calculateGestureInferenceFps,
    handSnapshotCanDriveGesture,
    normalizeSincroGestureRecognizerResult,
    runSincroGestureRecognizer,
    type SincroGestureRecognizerLike,
} from "./sincroGestureTrackerHelpers";

const GESTURE_RECOGNIZER_MODEL_PATH = "/3rd_party/gesture_recognizer.task";

export type SincroGestureDetectOptions = Record<never, never>;
export type { SincroGestureRecognizerLike } from "./sincroGestureTrackerHelpers";

export type SincroGestureTrackerOptions = {
    gestureRecognizer?: SincroGestureRecognizerLike;
};

/**
 * GestureRecognizer を production optional pass として実行する facade。
 *
 * MediaPipe raw result はこの class 内で `SincroGestureMotionSnapshot` へ落とし、Hand tracker の左右
 * assignment を正本にして MotionIntent 用 raw label だけを出す。初期化失敗、GPU unavailable、推論例外、
 * Hand 未検出は例外で runtime 全体を止めず lost snapshot と warning に変換する。
 */
export class SincroGestureTracker {
    private readonly recognizerSlot: MediaPipeModelSlot<SincroGestureRecognizerLike>;
    private lastInferenceEndedAtMs?: number;
    private lastRawResult?: TrackerRuntimeMediaPipeRawResult["gesture"];
    private snapshot: SincroGestureMotionSnapshot = createSincroGestureFallbackSnapshot({
        trackingEnabled: false,
    });

    constructor(options: SincroGestureTrackerOptions = {}) {
        this.recognizerSlot = new MediaPipeModelSlot(options.gestureRecognizer);
        if (options.gestureRecognizer) {
            this.snapshot = createSincroGestureFallbackSnapshot({
                trackingEnabled: true,
                nowMs: performance.now(),
            });
        }
    }

    /**
     * GestureRecognizerを要求delegateで初期化する。
     * 委譲先切替や `dispose()` と並行した旧世代初期化は完了時に自動 close して破棄する。
     */
    async initVision(delegatePreference: MediaPipeDelegatePreference = "auto"): Promise<void> {
        await this.recognizerSlot.init(
            delegatePreference,
            async (delegate) => {
                const vision = await loadMediaPipeVisionFileset();
                return GestureRecognizer.createFromOptions(vision, {
                    baseOptions: {
                        modelAssetPath: GESTURE_RECOGNIZER_MODEL_PATH,
                        delegate,
                    },
                    runningMode: "VIDEO",
                    numHands: 2,
                    minHandDetectionConfidence: 0.5,
                    minHandPresenceConfidence: 0.5,
                    minTrackingConfidence: 0.5,
                });
            },
            () => {
                this.snapshot = createSincroGestureFallbackSnapshot({
                    trackingEnabled: true,
                    nowMs: performance.now(),
                });
            },
            (error) => {
                this.snapshot = createSincroGestureFallbackSnapshot({
                    reason: error instanceof Error ? error.message : String(error),
                    nowMs: performance.now(),
                    warnings: ["model_not_loaded"],
                });
            },
        );
    }

    modelIsLoaded(): boolean {
        return this.recognizerSlot.isLoaded();
    }

    detect(
        videoFrame: TexImageSource,
        handSnapshot: SincroHandMotionSnapshot,
        timestampMs: number,
        options: SincroGestureDetectOptions = {},
    ): SincroGestureMotionSnapshot {
        void options;
        if (!handSnapshotCanDriveGesture(handSnapshot)) {
            this.snapshot = createSincroGestureFallbackSnapshot({
                reason: "gesture_tracking_requires_detected_hand",
                nowMs: timestampMs,
                warnings: ["no_hand_detected"],
            });
            this.lastRawResult = undefined;
            return this.getSnapshot();
        }
        if (!this.recognizerSlot.current) {
            this.snapshot = createSincroGestureFallbackSnapshot({
                reason: "GestureRecognizer model is not loaded.",
                nowMs: timestampMs,
                warnings: ["model_not_loaded"],
            });
            this.lastRawResult = undefined;
            return this.getSnapshot();
        }
        try {
            const detection = runSincroGestureRecognizer({
                gestureRecognizer: this.recognizerSlot.current,
                videoFrame,
                timestampMs,
            });
            this.lastRawResult = serializeGestureRecognizerResult(detection.result);
            const sides = normalizeSincroGestureRecognizerResult({
                result: detection.result,
                hand: handSnapshot,
            });
            const inferenceFps = calculateGestureInferenceFps({
                lastInferenceEndedAtMs: this.lastInferenceEndedAtMs,
                inferenceEndedAtMs: detection.inferenceEndedAtMs,
            });
            this.lastInferenceEndedAtMs = detection.inferenceEndedAtMs;
            this.snapshot = {
                trackingEnabled: true,
                source:
                    sides.left?.source === "gesture-recognizer" ||
                    sides.right?.source === "gesture-recognizer"
                        ? "gesture-recognizer"
                        : "lost",
                left: sides.left,
                right: sides.right,
                warnings: collectGestureWarnings(sides),
                inferenceTimeMs: detection.inferenceTimeMs,
                inferenceFps,
                lastUpdatedAtMs: timestampMs,
            };
            return this.getSnapshot();
        } catch (error) {
            this.snapshot = createSincroGestureFallbackSnapshot({
                reason: error instanceof Error ? error.message : String(error),
                nowMs: timestampMs,
                warnings: ["inference_failed"],
            });
            this.lastRawResult = undefined;
            return this.getSnapshot();
        }
    }

    getSnapshot(): SincroGestureMotionSnapshot {
        return cloneSincroGestureMotionSnapshot(this.snapshot);
    }

    getLastRawResult(): TrackerRuntimeMediaPipeRawResult["gesture"] | undefined {
        return this.lastRawResult;
    }

    stop(
        reason: string | undefined = undefined,
        nowMs: number = performance.now(),
    ): SincroGestureMotionSnapshot {
        this.snapshot = createSincroGestureFallbackSnapshot({
            reason,
            nowMs,
            trackingEnabled: false,
        });
        this.lastInferenceEndedAtMs = undefined;
        this.lastRawResult = undefined;
        return this.getSnapshot();
    }

    /** 保持中のGestureRecognizerを解放し、進行中の初期化も無効化する。 */
    dispose(): void {
        this.recognizerSlot.dispose();
        this.stop("GestureRecognizer disposed.");
    }
}

function collectGestureWarnings(input: {
    left?: { warnings: SincroGestureWarningCode[] };
    right?: { warnings: SincroGestureWarningCode[] };
}): SincroGestureWarningCode[] {
    return uniqueGestureWarnings([
        ...(input.left?.warnings ?? []),
        ...(input.right?.warnings ?? []),
    ]);
}
