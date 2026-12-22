/**
 * Tracker Worker が停止要求を受けた際に返す Face / Pose / Hand / Gesture の停止スナップショットを生成する。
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
import type { SincroTrackerWorkerStoppedMessage } from "./sincroTrackerWorkerTypes";

/** Worker 内で保持する 4 トラッカーの束。 */
export type WorkerTrackers = {
    faceTracker: SincroFaceTracker;
    poseTracker: SincroPoseTracker;
    handTracker: SincroHandTracker;
    gestureTracker: SincroGestureTracker;
};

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

/** 停止時の Gesture フォールバックスナップショットを生成する。 */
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

/** 停止時の Face フォールバックスナップショットを生成する。 */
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

/** 停止時の Pose フォールバックスナップショットを生成する。 */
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

/** 停止時の Hand フォールバックスナップショットを生成する。 */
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
