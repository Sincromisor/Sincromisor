import { FaceLandmarker, type FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import type { MediaPipeDelegate } from "../trackingRuntime/mediaPipeDelegate";
import { loadMediaPipeVisionFileset } from "../trackingRuntime/mediaPipeVisionFileset";
import { mapCropPointToFullFrame } from "../trackingRuntime/roiTracking/roiCoordinateMapping";
import type {
    SincroRoiObservation,
    SincroRoiPoint,
    SincroRoiRect,
} from "../trackingRuntime/roiTracking/roiTrackingTypes";
import {
    cloneSincroRoiObservation,
    DEFAULT_SINCRO_FACE_MOTION_SNAPSHOT,
    type SincroFaceMotionSnapshot,
} from "./sincroFaceMotionSnapshot";

const FACE_LANDMARKER_MODEL_PATH = "/3rd_party/face_landmarker.task";

export type SincroFaceLandmarkerLike = {
    detectForVideo(videoFrame: TexImageSource, timestampMs: number): FaceLandmarkerResult;
    close(): void;
};

/** 初期値および停止・初期化後の顔スナップショットを複製生成する。 */
export function createInitialFaceMotionSnapshot(
    overrides?: Partial<SincroFaceMotionSnapshot>,
): SincroFaceMotionSnapshot {
    return {
        ...DEFAULT_SINCRO_FACE_MOTION_SNAPSHOT,
        headPose: { ...DEFAULT_SINCRO_FACE_MOTION_SNAPSHOT.headPose },
        blendshapes: { ...DEFAULT_SINCRO_FACE_MOTION_SNAPSHOT.blendshapes },
        warnings: [...DEFAULT_SINCRO_FACE_MOTION_SNAPSHOT.warnings],
        ...overrides,
    };
}

/** 呼び出し側での変更が内部状態へ波及しないよう顔スナップショットを複製する。 */
export function cloneFaceMotionSnapshot(
    snapshot: SincroFaceMotionSnapshot,
): SincroFaceMotionSnapshot {
    return {
        ...snapshot,
        headPose: { ...snapshot.headPose },
        blendshapes: { ...snapshot.blendshapes },
        roi: cloneSincroRoiObservation(snapshot.roi),
        warnings: [...snapshot.warnings],
    };
}

/** 指定された MediaPipe delegate で本番用 FaceLandmarker を生成する。 */
export async function createSincroFaceLandmarker(
    delegate: MediaPipeDelegate,
): Promise<FaceLandmarker> {
    const vision = await loadMediaPipeVisionFileset();
    return FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
            modelAssetPath: FACE_LANDMARKER_MODEL_PATH,
            delegate,
        },
        runningMode: "VIDEO",
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
    });
}

export type SincroFaceLandmarkerInference = {
    result: FaceLandmarkerResult;
    inferenceTimeMs: number;
    inferenceEndedAtMs: number;
};

export function runSincroFaceLandmarker(input: {
    faceLandmarker: SincroFaceLandmarkerLike | undefined;
    videoFrame: TexImageSource;
    timestampMs: number;
}): SincroFaceLandmarkerInference {
    const inferenceStartedAtMs = performance.now();
    const result = input.faceLandmarker?.detectForVideo(input.videoFrame, input.timestampMs);
    const inferenceEndedAtMs = performance.now();
    if (result === undefined) {
        throw new Error("FaceLandmarker model is not loaded.");
    }
    return {
        result,
        inferenceTimeMs: inferenceEndedAtMs - inferenceStartedAtMs,
        inferenceEndedAtMs,
    };
}

export function calculateFaceInferenceFps(input: {
    lastInferenceEndedAtMs: number | undefined;
    inferenceEndedAtMs: number;
}): number {
    return input.lastInferenceEndedAtMs === undefined
        ? 0
        : 1000 / Math.max(1, input.inferenceEndedAtMs - input.lastInferenceEndedAtMs);
}

export function faceRoiIsUsable(roi: SincroRoiObservation): boolean {
    return (
        roi.source === "pose-face" &&
        roi.confidence > 0 &&
        roi.rect.width > 0 &&
        roi.rect.height > 0
    );
}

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

export function uniqueFaceWarnings(warnings: string[]): string[] {
    return warnings.filter((warning, index) => warnings.indexOf(warning) === index);
}

/** 推論未実行時のフォールバック判定と全画面代替結果の組み立てをまとめる。 */
export function buildFaceRoiFallbackParams(input: {
    result: FaceLandmarkerResult;
    inferenceTimeMs: number;
    previousInferenceTimeMs: number;
    lastRoiInferenceEndedAtMs: number | undefined;
    inferenceEndedAtMs: number;
    timestampMs: number;
    roi: SincroRoiObservation;
    warnings: string[];
}) {
    const inferenceFps = calculateFaceInferenceFps({
        lastInferenceEndedAtMs: input.lastRoiInferenceEndedAtMs,
        inferenceEndedAtMs: input.inferenceEndedAtMs,
    });
    return {
        result: input.result,
        inferenceTimeMs: input.previousInferenceTimeMs + input.inferenceTimeMs,
        inferenceFps,
        nowMs: input.timestampMs,
        source: "full-frame-fallback" as const,
        roi: input.roi,
        warnings: uniqueFaceWarnings(input.warnings),
    };
}
