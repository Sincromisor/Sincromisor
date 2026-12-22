/**
 * MediaPipe `FaceLandmarker` の生成・同期推論・推論 FPS 計算と顔スナップショット複製を担う。
 */
import { FaceLandmarker, type FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import type { MediaPipeDelegate } from "../trackingRuntime/mediaPipeDelegate";
import { loadMediaPipeVisionFileset } from "../trackingRuntime/mediaPipeVisionFileset";
import {
    cloneSincroRoiObservation,
    DEFAULT_SINCRO_FACE_MOTION_SNAPSHOT,
    type SincroFaceMotionSnapshot,
} from "./sincroFaceMotionSnapshot";

const FACE_LANDMARKER_MODEL_PATH = "/3rd_party/face_landmarker.task";

/** `SincroFaceTracker` が推論と破棄のみに依存する FaceLandmarker 境界。 */
export type SincroFaceLandmarkerLike = {
    detectForVideo(videoFrame: TexImageSource, timestampMs: number): FaceLandmarkerResult;
    close(): void;
};

/** 1 回の顔推論結果と所要時間・終了時刻の組。 */
export type SincroFaceLandmarkerInference = {
    result: FaceLandmarkerResult;
    inferenceTimeMs: number;
    inferenceEndedAtMs: number;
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

/** 読込済み FaceLandmarker で 1 フレームを同期推論し所要時間を計測する。 */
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

/** 前回終了時刻との差分から顔推論の実効 FPS を算出する。 */
export function calculateFaceInferenceFps(input: {
    lastInferenceEndedAtMs: number | undefined;
    inferenceEndedAtMs: number;
}): number {
    return input.lastInferenceEndedAtMs === undefined
        ? 0
        : 1000 / Math.max(1, input.inferenceEndedAtMs - input.lastInferenceEndedAtMs);
}
