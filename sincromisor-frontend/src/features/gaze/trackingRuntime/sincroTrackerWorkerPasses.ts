/**
 * Tracker Worker におけるトラッカー遅延読込・初期化文言・Hand/Gesture 任意推論パスを担う。
 */
import type { SincroGestureMotionSnapshot } from "../gestureTracking/sincroGestureMotionSnapshot";
import { createSincroGestureFallbackSnapshot } from "../gestureTracking/sincroGestureMotionSnapshot";
import type { SincroGestureTracker } from "../gestureTracking/sincroGestureTracker";
import type { SincroHandMotionSnapshot } from "../handTracking/sincroHandMotionSnapshot";
import { createSincroHandFallbackSnapshot } from "../handTracking/sincroHandMotionSnapshot";
import type { SincroHandTracker } from "../handTracking/sincroHandTracker";
import type { SincroPoseTracker } from "../poseTracking/sincroPoseTracker";
import type { MediaPipeDelegatePreference } from "./mediaPipeDelegate";
import type { WorkerTrackers } from "./sincroTrackerWorkerStoppedSnapshots";
import type { SincroTrackerWorkerDetectMessage } from "./sincroTrackerWorkerTypes";

/** Worker 初期化および任意パス有効化に使う設定オブジェクト。 */
export type WorkerTrackerInitOptions = {
    poseEnabled: boolean;
    handEnabled: boolean;
    gestureEnabled: boolean;
    faceRoiEnabled: boolean;
    delegatePreference?: MediaPipeDelegatePreference;
};

/** Worker 内で利用する 4 トラッカーを遅延動的 import でまとめて生成する。 */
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

/** 失敗例外を Worker 状態・エラー通知向けの文字列へ整形する。 */
export function formatWorkerErrorDetail(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** 有効なトラッカー種別に応じた読込中ステータスメッセージを返す。 */
export function buildWorkerLoadingMessage(
    options: Pick<
        WorkerTrackerInitOptions,
        "poseEnabled" | "handEnabled" | "gestureEnabled" | "faceRoiEnabled"
    >,
): string {
    const { poseEnabled, handEnabled, gestureEnabled, faceRoiEnabled } = options;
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
