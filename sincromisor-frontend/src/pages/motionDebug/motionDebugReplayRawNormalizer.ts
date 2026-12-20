/**
 * motion-debug リプレイ向けの raw MediaPipe 結果正規化と NDJSON ログ直列化を担う純粋モジュール。
 * 再生ライフサイクルやタイマー状態を持たず、保存済みフレームから各観測スナップショットを生成する。
 */
import type {
    SincroMotionDebugFrame,
    SincroMotionDebugLogManifest,
} from "../../character/motionEvaluation/motionDebugLogSchema";
import type { SincroMotionReplayRawResultFrame } from "../../character/motionEvaluation/motionReplayRawResultSchema";
import { normalizeSincroFaceLandmarkerResult } from "../../features/gaze/faceTracking/sincroFaceTrackerNormalizer";
import {
    createSincroGestureFallbackSnapshot,
    type SincroGestureMotionSnapshot,
    uniqueGestureWarnings,
} from "../../features/gaze/gestureTracking/sincroGestureMotionSnapshot";
import { normalizeSincroGestureRecognizerResult } from "../../features/gaze/gestureTracking/sincroGestureTrackerHelpers";
import { assignSincroHandObservationsToPose } from "../../features/gaze/handTracking/sincroHandAssignment";
import type { SincroHandPoseWrist } from "../../features/gaze/handTracking/sincroHandAssignmentSnapshot";
import type { SincroHandMotionSnapshot } from "../../features/gaze/handTracking/sincroHandMotionSnapshot";
import { normalizeSincroHandLandmarkerResult } from "../../features/gaze/handTracking/sincroHandNormalization";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import {
    normalizeSincroPoseLandmarkerResult,
    type SincroPoseLandmarkerResultInput,
} from "../../features/gaze/poseTracking/sincroPoseTrackerNormalizer";

/** マニフェストとフレーム列を motion-debug 形式の NDJSON 文字列へ変換する。 */
export function formatMotionDebugReplayLogText(
    manifest: SincroMotionDebugLogManifest,
    frames: readonly SincroMotionDebugFrame[],
): string {
    return [
        JSON.stringify({ recordType: "manifest", manifest }),
        ...frames.map((frame) => JSON.stringify({ recordType: "frame", frame })),
    ].join("\n");
}

/** 保存済み raw pose 結果を正規化済み Pose スナップショットへ変換する。 */
export function normalizeReplayPose(
    raw: SincroMotionReplayRawResultFrame,
    mediaTimeMs: number,
): SincroPoseMotionSnapshot | undefined {
    if (raw.pose === undefined) {
        return undefined;
    }
    const normalized = normalizeSincroPoseLandmarkerResult({
        result: raw.pose satisfies SincroPoseLandmarkerResultInput,
        inferenceTimeMs: 0,
        inferenceFps: 0,
        nowMs: mediaTimeMs,
        consecutiveFailures: 0,
    });
    return normalized.snapshot;
}

/** 保存済み raw face 結果を正規化済み Face スナップショットへ変換する。 */
export function normalizeReplayFace(raw: SincroMotionReplayRawResultFrame, mediaTimeMs: number) {
    if (raw.face === undefined) {
        return undefined;
    }
    return normalizeSincroFaceLandmarkerResult({
        result: raw.face,
        inferenceTimeMs: 0,
        inferenceFps: 0,
        nowMs: mediaTimeMs,
        source: "full-frame",
        warnings: [],
    });
}

/** 保存済み raw hand 結果を Pose の手首位置と突き合わせて左右 Hand スナップショットへ変換する。 */
export function normalizeReplayHand(
    raw: SincroMotionReplayRawResultFrame,
    pose: SincroPoseMotionSnapshot,
    previousHand: SincroHandMotionSnapshot | undefined,
    mediaTimeMs: number,
): SincroHandMotionSnapshot | undefined {
    if (raw.hand === undefined) {
        return undefined;
    }
    const assignment = assignSincroHandObservationsToPose({
        observations: normalizeSincroHandLandmarkerResult({ result: raw.hand }),
        leftWrist: replayPoseWrist("left", pose),
        rightWrist: replayPoseWrist("right", pose),
        source: "full-frame-fallback",
        previous: previousHand,
    });
    return {
        trackingEnabled: true,
        detected: assignment.leftHand.detected || assignment.rightHand.detected,
        leftHand: assignment.leftHand,
        rightHand: assignment.rightHand,
        inferenceTimeMs: 0,
        inferenceFps: 0,
        lastUpdatedAtMs: mediaTimeMs,
    };
}

/** 保存済み raw gesture 結果を正規化済み Gesture スナップショットへ変換する。 */
export function normalizeReplayGesture(
    raw: SincroMotionReplayRawResultFrame,
    hand: SincroHandMotionSnapshot,
    mediaTimeMs: number,
): SincroGestureMotionSnapshot | undefined {
    if (raw.gesture === undefined) {
        return undefined;
    }
    const sides = normalizeSincroGestureRecognizerResult({
        result: raw.gesture,
        hand,
    });
    const warnings = uniqueGestureWarnings([
        ...(sides.left?.warnings ?? []),
        ...(sides.right?.warnings ?? []),
    ]);
    if (sides.left === undefined && sides.right === undefined) {
        return createSincroGestureFallbackSnapshot({
            reason: "raw_gesture_categories_missing",
            nowMs: mediaTimeMs,
            warnings: ["categories_missing"],
        });
    }
    return {
        trackingEnabled: true,
        source:
            sides.left?.source === "gesture-recognizer" ||
            sides.right?.source === "gesture-recognizer"
                ? "gesture-recognizer"
                : "lost",
        left: sides.left,
        right: sides.right,
        warnings,
        inferenceTimeMs: 0,
        inferenceFps: 0,
        lastUpdatedAtMs: mediaTimeMs,
    };
}

/** 1 フレーム分の raw MediaPipe 結果から face / pose / hand / gesture スナップショットを一括正規化する。 */
export function normalizeReplayRawFrame(
    raw: SincroMotionReplayRawResultFrame,
    mediaTimeMs: number,
    previousHand?: SincroHandMotionSnapshot,
): {
    face: ReturnType<typeof normalizeReplayFace>;
    pose: SincroPoseMotionSnapshot | undefined;
    hand: SincroHandMotionSnapshot | undefined;
    gesture: SincroGestureMotionSnapshot | undefined;
} {
    const face = normalizeReplayFace(raw, mediaTimeMs);
    const pose = normalizeReplayPose(raw, mediaTimeMs);
    const hand =
        pose === undefined || raw.hand === undefined
            ? undefined
            : normalizeReplayHand(raw, pose, previousHand, mediaTimeMs);
    const gesture =
        hand === undefined || raw.gesture === undefined
            ? undefined
            : normalizeReplayGesture(raw, hand, mediaTimeMs);
    return { face, pose, hand, gesture };
}

function replayPoseWrist(
    side: "left" | "right",
    pose: SincroPoseMotionSnapshot,
): SincroHandPoseWrist {
    const wrist = side === "left" ? pose.leftArm.targets.wrist : pose.rightArm.targets.wrist;
    if (wrist.quality === "lost" || !wrist.hasFiniteCoordinates) {
        return {
            side,
            confidence: 0,
        };
    }
    return {
        side,
        point: [wrist.cameraX, wrist.cameraY],
        confidence: wrist.confidence,
    };
}
