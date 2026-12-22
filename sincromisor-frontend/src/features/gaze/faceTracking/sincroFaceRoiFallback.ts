/**
 * 顔 ROI 推論の有効性検証・ROI 内座標の全画面中心推定・全画面フォールバック引数構築を担う。
 */
import type { FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import { mapCropPointToFullFrame } from "../trackingRuntime/roiTracking/roiCoordinateMapping";
import type {
    SincroRoiObservation,
    SincroRoiPoint,
    SincroRoiRect,
} from "../trackingRuntime/roiTracking/roiTrackingTypes";
import { calculateFaceInferenceFps } from "./sincroFaceLandmarkerRuntime";

/** Pose 由来 ROI が切り抜き顔推論に利用可能な面積・信頼度を持つか判定する。 */
export function faceRoiIsUsable(roi: SincroRoiObservation): boolean {
    return (
        roi.source === "pose-face" &&
        roi.confidence > 0 &&
        roi.rect.width > 0 &&
        roi.rect.height > 0
    );
}

/** ROI 切り抜き内で検出した顔ランドマーク群から全画面正規化座標上の中心点を推定する。 */
export function estimateFaceCenterInFullFrame(
    roi: SincroRoiRect,
    result: FaceLandmarkerResult,
): SincroRoiPoint | undefined {
    const landmarks = result.faceLandmarks[0];
    if (landmarks === undefined || landmarks.length === 0) {
        return undefined;
    }
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (const landmark of landmarks) {
        if (!Number.isFinite(landmark.x) || !Number.isFinite(landmark.y)) {
            continue;
        }
        sumX += landmark.x;
        sumY += landmark.y;
        count += 1;
    }
    if (count === 0) {
        return undefined;
    }
    return mapCropPointToFullFrame(roi, [sumX / count, sumY / count]);
}

/** 顔推論の警告配列から初出順を保って重複を除去する。 */
export function uniqueFaceWarnings(warnings: string[]): string[] {
    return warnings.filter((warning, index) => warnings.indexOf(warning) === index);
}

/** ROI 推論失敗後に全画面推論へ切り替えた際の結果正規化パラメータを組み立てる。 */
export function buildFaceRoiFallbackParams(input: {
    result: FaceLandmarkerResult;
    inferenceTimeMs: number;
    previousInferenceTimeMs: number;
    lastRoiInferenceEndedAtMs: number | undefined;
    inferenceEndedAtMs: number;
    timestampMs: number;
    roi: SincroRoiObservation;
    warnings: string[];
}): {
    result: FaceLandmarkerResult;
    inferenceTimeMs: number;
    inferenceFps: number;
    nowMs: number;
    source: "full-frame-fallback";
    roi: SincroRoiObservation;
    warnings: string[];
} {
    const inferenceFps = calculateFaceInferenceFps({
        lastInferenceEndedAtMs: input.lastRoiInferenceEndedAtMs,
        inferenceEndedAtMs: input.inferenceEndedAtMs,
    });
    return {
        result: input.result,
        inferenceTimeMs: input.previousInferenceTimeMs + input.inferenceTimeMs,
        inferenceFps,
        nowMs: input.timestampMs,
        source: "full-frame-fallback",
        roi: input.roi,
        warnings: uniqueFaceWarnings(input.warnings),
    };
}
