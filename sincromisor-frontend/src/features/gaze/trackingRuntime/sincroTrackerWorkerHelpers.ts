/**
 * Tracker Worker で使う停止スナップショット生成、状態文言、WASM import 橋渡しを集約する。
 */
import type { SincroFaceMotionSnapshot } from "../faceTracking/sincroFaceMotionSnapshot";
import type { SincroFaceTracker } from "../faceTracking/sincroFaceTracker";
import type { SincroGestureMotionSnapshot } from "../gestureTracking/sincroGestureMotionSnapshot";
import { createSincroGestureFallbackSnapshot } from "../gestureTracking/sincroGestureMotionSnapshot";
import type { SincroGestureTracker } from "../gestureTracking/sincroGestureTracker";
import type { SincroHandMotionSnapshot } from "../handTracking/sincroHandMotionSnapshot";
import { createSincroHandFallbackSnapshot } from "../handTracking/sincroHandMotionSnapshot";
import type { SincroHandTracker } from "../handTracking/sincroHandTracker";
import { DEFAULT_SINCRO_POSE_TARGET_POINT_SNAPSHOT } from "../poseTracking/sincroPoseMotionSnapshot";
import type { SincroPoseTracker } from "../poseTracking/sincroPoseTracker";
import type {
    SincroTrackerWorkerDetectMessage,
    SincroTrackerWorkerStoppedMessage,
} from "./sincroTrackerWorkerTypes";

export type WorkerTrackers = {
    faceTracker: SincroFaceTracker;
    poseTracker: SincroPoseTracker;
    handTracker: SincroHandTracker;
    gestureTracker: SincroGestureTracker;
};

/** Worker 内で利用する4トラッカーを遅延動的 import でまとめて生成する。 */
export async function loadWorkerTrackers(): Promise<WorkerTrackers> {
    const [
        { SincroFaceTracker: FaceTracker },
        { SincroPoseTracker: PoseTracker },
        { SincroHandTracker: HandTracker },
        { SincroGestureTracker: GestureTracker },
    ] = await Promise.all([
        import("../faceTracking/sincroFaceTracker"),
        import("../poseTracking/sincroPoseTracker"),
        import("../handTracking/sincroHandTracker"),
        import("../gestureTracking/sincroGestureTracker"),
    ]);
    return {
        faceTracker: new FaceTracker(),
        poseTracker: new PoseTracker(),
        handTracker: new HandTracker(),
        gestureTracker: new GestureTracker(),
    };
}

/** Worker の stop 要求に対する停止スナップショット応答を組み立てる。 */
export function buildWorkerStoppedMessage(params: {
    trackers: Partial<WorkerTrackers>;
    reason: string | undefined;
    nowMs: number;
}): SincroTrackerWorkerStoppedMessage {
    const { trackers, reason, nowMs } = params;
    return {
        type: "stopped",
        face: trackers.faceTracker?.stop(reason, nowMs) ?? createStoppedFaceSnapshot(reason, nowMs),
        pose: trackers.poseTracker?.stop(reason, nowMs) ?? createStoppedPoseSnapshot(reason, nowMs),
        hand: trackers.handTracker?.stop(reason, nowMs) ?? createStoppedHandSnapshot(reason, nowMs),
        gesture:
            trackers.gestureTracker?.stop(reason, nowMs) ??
            createStoppedGestureSnapshot(reason, nowMs),
    };
}

/** Worker 内で Hand 任意パスを実行または未準備フォールバックへ変換する。 */
export function detectWorkerHandPass(params: {
    message: SincroTrackerWorkerDetectMessage;
    pose: ReturnType<SincroPoseTracker["detect"]> | undefined;
    handTracker: SincroHandTracker | undefined;
    handInitialized: boolean;
    handInitializationFailureReason: string | undefined;
}): SincroHandMotionSnapshot | undefined {
    const { message, pose, handTracker, handInitialized, handInitializationFailureReason } = params;
    if (!message.handEnabled) return undefined;
    if (pose === undefined) {
        return handTracker?.stop("hand_tracking_requires_pose", message.timestampMs);
    }
    if (!handInitialized) {
        return createSincroHandFallbackSnapshot({
            reason: handInitializationFailureReason ?? "HandLandmarker model is not loaded.",
            nowMs: message.timestampMs,
            warnings: ["model_not_loaded"],
        });
    }
    return handTracker?.detect(message.frame, pose, message.timestampMs);
}

/** Worker 内で Gesture 任意パスを実行または未準備フォールバックへ変換する。 */
export function detectWorkerGesturePass(params: {
    message: SincroTrackerWorkerDetectMessage;
    hand: SincroHandMotionSnapshot | undefined;
    gestureTracker: SincroGestureTracker | undefined;
    gestureInitialized: boolean;
    gestureInitializationFailureReason: string | undefined;
}): SincroGestureMotionSnapshot | undefined {
    const {
        message,
        hand,
        gestureTracker,
        gestureInitialized,
        gestureInitializationFailureReason,
    } = params;
    if (!message.gestureEnabled) return undefined;
    if (hand === undefined) {
        return createSincroGestureFallbackSnapshot({
            reason: "gesture_tracking_requires_hand",
            nowMs: message.timestampMs,
            warnings: ["no_hand_detected"],
        });
    }
    if (!gestureInitialized) {
        return createSincroGestureFallbackSnapshot({
            reason: gestureInitializationFailureReason ?? "GestureRecognizer model is not loaded.",
            nowMs: message.timestampMs,
            warnings: ["model_not_loaded"],
        });
    }
    return gestureTracker?.detect(message.frame, hand, message.timestampMs);
}

type MediaPipeWorkerGlobal = typeof self & {
    import?: (path: string) => Promise<unknown>;
};

/** module Worker 内で MediaPipe Tasks Vision の Emscripten loader を読み込めるよう橋渡しする。 */
export function installMediaPipeWorkerImportShim(workerGlobal: MediaPipeWorkerGlobal): void {
    workerGlobal.import ??= async (path: string) => {
        const response = await fetch(normalizeMediaPipeImportPath(path));
        if (!response.ok) {
            throw new Error(
                `Failed to fetch MediaPipe wasm loader: ${response.status} ${response.statusText}`,
            );
        }
        const code = await response.text();
        new Function(
            "self",
            `${code}\n;self.ModuleFactory = typeof ModuleFactory !== "undefined" ? ModuleFactory : self.ModuleFactory;`,
        )(workerGlobal);
    };
}

export function formatWorkerErrorDetail(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function normalizeMediaPipeImportPath(path: string): string {
    return path.replace("?import&", "?").replace("&import", "");
}

export function buildWorkerLoadingMessage(
    poseEnabled: boolean,
    handEnabled: boolean,
    gestureEnabled: boolean,
    faceRoiEnabled: boolean,
): string {
    if (poseEnabled && handEnabled && gestureEnabled) {
        return "Loading FaceLandmarker, PoseLandmarker, HandLandmarker and GestureRecognizer";
    }
    if (poseEnabled && handEnabled) {
        return "Loading FaceLandmarker, PoseLandmarker and HandLandmarker";
    }
    if (poseEnabled || handEnabled || faceRoiEnabled) {
        return "Loading FaceLandmarker and PoseLandmarker";
    }
    return "Loading FaceLandmarker";
}

export function createStoppedGestureSnapshot(
    reason: string | undefined,
    nowMs: number,
): SincroGestureMotionSnapshot {
    return createSincroGestureFallbackSnapshot({
        reason,
        nowMs,
        trackingEnabled: false,
    });
}

export function createStoppedFaceSnapshot(
    reason: string | undefined,
    nowMs: number,
): SincroFaceMotionSnapshot {
    return {
        trackingEnabled: false,
        detected: false,
        confidence: 0,
        headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        blendshapes: {},
        source: "lost",
        warnings: [],
        inferenceTimeMs: 0,
        inferenceFps: 0,
        lastUpdatedAtMs: nowMs,
        fallbackReason: reason,
    };
}

export function createStoppedPoseSnapshot(reason: string | undefined, nowMs: number) {
    return {
        trackingEnabled: false,
        detected: false,
        confidence: 0,
        upperBody: {
            shoulderRoll: 0,
            torsoLean: 0,
            shoulderWidth: 0,
            shoulderCenterX: 0.5,
            shoulderCenterY: 0.5,
            hipCenterTracked: false,
        },
        leftArm: {
            tracked: false,
            confidence: 0,
            upperArmLift: 0,
            upperArmOpen: 0,
            lowerArmFlex: 0,
            wristRaise: 0,
            targets: createStoppedArmTargets(),
        },
        rightArm: {
            tracked: false,
            confidence: 0,
            upperArmLift: 0,
            upperArmOpen: 0,
            lowerArmFlex: 0,
            wristRaise: 0,
            targets: createStoppedArmTargets(),
        },
        lowerBodyTargets: {
            leftHip: createStoppedTargetPoint(),
            rightHip: createStoppedTargetPoint(),
            leftKnee: createStoppedTargetPoint(),
            rightKnee: createStoppedTargetPoint(),
            leftAnkle: createStoppedTargetPoint(),
            rightAnkle: createStoppedTargetPoint(),
        },
        inferenceTimeMs: 0,
        inferenceFps: 0,
        consecutiveFailures: 0,
        degradedToFaceOnly: false,
        lastUpdatedAtMs: nowMs,
        fallbackReason: reason,
    };
}

export function createStoppedHandSnapshot(
    reason: string | undefined,
    nowMs: number,
): SincroHandMotionSnapshot {
    return createSincroHandFallbackSnapshot({
        reason,
        nowMs,
        trackingEnabled: false,
    });
}

function createStoppedArmTargets() {
    return {
        shoulder: createStoppedTargetPoint(),
        elbow: createStoppedTargetPoint(),
        wrist: createStoppedTargetPoint(),
    };
}

function createStoppedTargetPoint() {
    return {
        ...DEFAULT_SINCRO_POSE_TARGET_POINT_SNAPSHOT,
        world: { ...DEFAULT_SINCRO_POSE_TARGET_POINT_SNAPSHOT.world },
    };
}
