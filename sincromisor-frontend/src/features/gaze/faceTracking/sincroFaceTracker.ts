import type { SincroPoseMotionSnapshot } from "../poseTracking/sincroPoseMotionSnapshot";
import {
    type MediaPipeDelegatePreference,
    MediaPipeModelSlot,
} from "../trackingRuntime/mediaPipeDelegate";
import {
    serializeFaceLandmarkerResult,
    type TrackerRuntimeMediaPipeRawResult,
} from "../trackingRuntime/mediaPipeRawResultSerializer";
import {
    calculateRoiConsistency,
    createFaceRoiFromPose,
} from "../trackingRuntime/roiTracking/roiCoordinateMapping";
import type { SincroRoiObservation } from "../trackingRuntime/roiTracking/roiTrackingTypes";
import {
    calculateFaceInferenceFps,
    cloneFaceMotionSnapshot,
    createInitialFaceMotionSnapshot,
    createSincroFaceLandmarker,
    runSincroFaceLandmarker,
    type SincroFaceLandmarkerLike,
} from "./sincroFaceLandmarkerRuntime";
import type { SincroFaceMotionSnapshot } from "./sincroFaceMotionSnapshot";
import { createDefaultRoiCropFrame, type SincroFaceRoiCropFactory } from "./sincroFaceRoiCropFrame";
import {
    buildFaceRoiFallbackParams,
    estimateFaceCenterInFullFrame,
    faceRoiIsUsable,
    uniqueFaceWarnings,
} from "./sincroFaceRoiFallback";
import {
    createSincroFaceFallbackSnapshot,
    normalizeSincroFaceLandmarkerResult,
} from "./sincroFaceTrackerNormalizer";

const ROI_MISSING_WARNING = "roi_missing";

/** 将来のROI推論設定を互換性を保って追加するための予約領域。 */
export type SincroFaceDetectWithRoiOptions = Record<never, never>;
export type { SincroFaceLandmarkerLike } from "./sincroFaceLandmarkerRuntime";
export type { SincroFaceRoiCropFactory } from "./sincroFaceRoiCropFrame";

/** 顔追跡器の実装差し替えとROI切り抜き生成を注入する初期化設定。 */
export type SincroFaceTrackerOptions = {
    faceLandmarker?: SincroFaceLandmarkerLike;
    createCropFrame?: SincroFaceRoiCropFactory;
};

/**
 * FaceLandmarker の生結果を、VRMリターゲットが扱いやすい内部スナップショットへ正規化する。
 *
 * DOMやUI更新は持ち込まず、TrackerRuntimeから渡された映像フレームだけを同期推論する。
 * 同一フレームの追加推論ではMediaPipe用時刻だけを補正し、スナップショットの時刻は映像時刻を維持する。
 */
export class SincroFaceTracker {
    private readonly landmarkerSlot: MediaPipeModelSlot<SincroFaceLandmarkerLike>;
    private lastMediaPipeTimestampMs?: number;
    private lastFullFrameInferenceEndedAtMs?: number;
    private lastRoiInferenceEndedAtMs?: number;
    private lastRawResult?: TrackerRuntimeMediaPipeRawResult["face"];
    private snapshot: SincroFaceMotionSnapshot = createInitialFaceMotionSnapshot();
    private readonly createCropFrame: SincroFaceRoiCropFactory;

    /** 指定された実装、または遅延初期化する本番用FaceLandmarkerで追跡器を作る。 */
    constructor(options: SincroFaceTrackerOptions = {}) {
        this.createCropFrame = options.createCropFrame ?? createDefaultRoiCropFrame;
        this.landmarkerSlot = new MediaPipeModelSlot(options.faceLandmarker);
        if (options.faceLandmarker) {
            this.snapshot = { ...this.snapshot, trackingEnabled: true };
        }
    }

    /**
     * FaceLandmarkerを要求delegateで初期化する。
     * 委譲先切替や `dispose()` と並行した旧世代初期化は完了時に自動 close して破棄する。
     */
    async initVision(delegatePreference: MediaPipeDelegatePreference = "auto"): Promise<void> {
        await this.landmarkerSlot.init(
            delegatePreference,
            (delegate) => createSincroFaceLandmarker(delegate),
            () => {
                this.lastMediaPipeTimestampMs = undefined;
                this.snapshot = createInitialFaceMotionSnapshot({
                    trackingEnabled: true,
                    lastUpdatedAtMs: performance.now(),
                });
            },
            () => {
                this.snapshot = createSincroFaceFallbackSnapshot(
                    "FaceLandmarker の初期化に失敗しました。",
                    performance.now(),
                );
            },
        );
    }

    /** 推論可能なFaceLandmarkerがあるかを返す。 */
    modelIsLoaded(): boolean {
        return this.landmarkerSlot.isLoaded();
    }
    /** 最新の全画面推論結果を、記録可能なMediaPipe形式で返す。 */
    getLastRawResult(): TrackerRuntimeMediaPipeRawResult["face"] | undefined {
        return this.lastRawResult;
    }
    /** 呼び出し側で変更しても内部状態へ影響しない現在のスナップショットを返す。 */
    getSnapshot(): SincroFaceMotionSnapshot {
        return cloneFaceMotionSnapshot(this.snapshot);
    }

    /** 全画面の顔推論を実行し、入力された映像時刻を持つスナップショットを返す。 */
    detect(videoFrame: TexImageSource, timestampMs: number): SincroFaceMotionSnapshot {
        if (!this.landmarkerSlot.current) {
            this.lastRawResult = undefined;
            return this.failNotLoaded(timestampMs);
        }

        const inference = this.runFaceLandmarker(videoFrame, timestampMs);
        this.lastRawResult = serializeFaceLandmarkerResult(inference.result);
        const inferenceFps = calculateFaceInferenceFps({
            lastInferenceEndedAtMs: this.lastFullFrameInferenceEndedAtMs,
            inferenceEndedAtMs: inference.inferenceEndedAtMs,
        });
        this.lastFullFrameInferenceEndedAtMs = inference.inferenceEndedAtMs;
        this.snapshot = normalizeSincroFaceLandmarkerResult({
            result: inference.result,
            inferenceTimeMs: inference.inferenceTimeMs,
            inferenceFps,
            nowMs: timestampMs,
            source: "full-frame",
            warnings: [],
        });
        return this.snapshot;
    }

    /** Pose由来の顔領域を試し、検出できない場合は同一フレームの全画面推論へ切り替える。 */
    detectWithRoi(
        videoFrame: TexImageSource,
        poseSnapshot: SincroPoseMotionSnapshot,
        timestampMs: number,
        options: SincroFaceDetectWithRoiOptions = {},
    ): SincroFaceMotionSnapshot {
        void options;
        if (!this.landmarkerSlot.current) return this.failNotLoaded(timestampMs);
        const roi = createFaceRoiFromPose({ pose: poseSnapshot });
        if (!faceRoiIsUsable(roi)) {
            return this.detectFullFrameFallback(videoFrame, timestampMs, roi, roi.warnings);
        }
        const cropFrame = this.createCropFrame({ videoFrame, roi });
        if (cropFrame === undefined) {
            return this.detectFullFrameFallback(videoFrame, timestampMs, roi, [
                ...roi.warnings,
                ROI_MISSING_WARNING,
            ]);
        }
        const roiDetection = this.runFaceLandmarker(cropFrame, timestampMs);
        if (roiDetection.result.faceLandmarks.length === 0) {
            return this.detectFullFrameFallback(
                videoFrame,
                timestampMs,
                roi,
                uniqueFaceWarnings([...roi.warnings, ROI_MISSING_WARNING]),
                roiDetection.inferenceTimeMs,
            );
        }
        const consistency = calculateRoiConsistency({
            expected: roi.referencePoint,
            observed: estimateFaceCenterInFullFrame(roi.rect, roiDetection.result),
        });
        const warnings = uniqueFaceWarnings([...roi.warnings, ...consistency.warnings]);
        if (consistency.score === 0) {
            return this.detectFullFrameFallback(
                videoFrame,
                timestampMs,
                roi,
                warnings,
                roiDetection.inferenceTimeMs,
            );
        }
        const inferenceFps = calculateFaceInferenceFps({
            lastInferenceEndedAtMs: this.lastRoiInferenceEndedAtMs,
            inferenceEndedAtMs: roiDetection.inferenceEndedAtMs,
        });
        this.lastRoiInferenceEndedAtMs = roiDetection.inferenceEndedAtMs;
        this.snapshot = normalizeSincroFaceLandmarkerResult({
            result: roiDetection.result,
            inferenceTimeMs: roiDetection.inferenceTimeMs,
            inferenceFps,
            nowMs: timestampMs,
            source: "roi",
            roi,
            warnings,
        });
        return this.snapshot;
    }

    /** 公開する追跡状態を停止状態へ戻す。MediaPipe用時刻は保持して再開時の巻き戻りを防ぐ。 */
    stop(
        reason: string | undefined = undefined,
        nowMs: number = performance.now(),
    ): SincroFaceMotionSnapshot {
        this.snapshot = createInitialFaceMotionSnapshot({
            fallbackReason: reason,
            lastUpdatedAtMs: nowMs,
        });
        this.lastFullFrameInferenceEndedAtMs = undefined;
        this.lastRoiInferenceEndedAtMs = undefined;
        this.lastRawResult = undefined;
        return this.getSnapshot();
    }

    /** FaceLandmarkerを解放し、進行中の初期化の無効化と推論時刻・公開状態の初期化を行う。 */
    dispose(): void {
        this.landmarkerSlot.dispose();
        this.lastMediaPipeTimestampMs = undefined;
        this.stop("FaceLandmarker disposed.");
    }

    private detectFullFrameFallback(
        videoFrame: TexImageSource,
        timestampMs: number,
        roi: SincroRoiObservation,
        warnings: string[],
        previousInferenceTimeMs = 0,
    ): SincroFaceMotionSnapshot {
        if (!this.landmarkerSlot.current) return this.failNotLoaded(timestampMs);

        const fallback = this.runFaceLandmarker(videoFrame, timestampMs);
        const params = buildFaceRoiFallbackParams({
            result: fallback.result,
            inferenceTimeMs: fallback.inferenceTimeMs,
            previousInferenceTimeMs,
            lastRoiInferenceEndedAtMs: this.lastRoiInferenceEndedAtMs,
            inferenceEndedAtMs: fallback.inferenceEndedAtMs,
            timestampMs,
            roi,
            warnings,
        });
        this.lastRoiInferenceEndedAtMs = fallback.inferenceEndedAtMs;
        this.snapshot = normalizeSincroFaceLandmarkerResult(params);
        return this.snapshot;
    }

    private runFaceLandmarker(videoFrame: TexImageSource, timestampMs: number) {
        return runSincroFaceLandmarker({
            faceLandmarker: this.landmarkerSlot.current,
            videoFrame,
            timestampMs: this.nextMediaPipeTimestampMs(timestampMs),
        });
    }

    /**
     * MediaPipeの`VIDEO`グラフが要求する厳密な単調増加へ推論呼び出し時刻を合わせる。
     *
     * 全画面、ROI、代替推論は同じインスタンスを共有するため同一映像時刻になり得る。
     * 補正値はMediaPipe境界だけで使い、記録と推論間隔判定の正本時刻には反映しない。
     */
    private nextMediaPipeTimestampMs(timestampMs: number): number {
        const nextTimestampMs =
            this.lastMediaPipeTimestampMs === undefined
                ? timestampMs
                : Math.max(timestampMs, this.lastMediaPipeTimestampMs + 1);
        this.lastMediaPipeTimestampMs = nextTimestampMs;
        return nextTimestampMs;
    }

    private failNotLoaded(timestampMs: number): SincroFaceMotionSnapshot {
        this.snapshot = createSincroFaceFallbackSnapshot(
            "FaceLandmarker model is not loaded.",
            timestampMs,
        );
        return this.snapshot;
    }
}
