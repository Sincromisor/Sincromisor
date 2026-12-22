/**
 * 追跡エンジンを初期化し、Workerの障害時にはメインスレッドへ切り替える。
 * 利用者の中断は呼出元へ返し、映像の接続・終了と通知はTrackerRuntimeへ残す。
 */
import { frontendLogger } from "../../../shared/logging/appLogger";
import type { SincroFaceTracker } from "../faceTracking/sincroFaceTracker";
import type { SincroGestureTracker } from "../gestureTracking/sincroGestureTracker";
import type { SincroHandTracker } from "../handTracking/sincroHandTracker";
import type { SincroPoseTracker } from "../poseTracking/sincroPoseTracker";
import type { MediaPipeDelegatePreference } from "./mediaPipeDelegate";
import { SincroTrackerWorkerClient } from "./sincroTrackerWorkerClient";

type TrackerRuntimeEngineInitializerOptions = {
    faceTracker: SincroFaceTracker;
    poseTracker: SincroPoseTracker;
    handTracker: SincroHandTracker;
    gestureTracker: SincroGestureTracker;
    workerClient: SincroTrackerWorkerClient;
    poseTrackingEnabled: boolean;
    handTrackingEnabled: boolean;
    gestureTrackingEnabled: boolean;
    faceRoiTrackingEnabled: boolean;
    delegatePreference?: MediaPipeDelegatePreference;
    preferWorker: boolean;
    assertCurrent: () => void;
    onWorkerFallback: (reason: string) => void;
    onPoseInitializationFallback: (reason: string, nowMs: number) => void;
    onHandInitializationFallback: (reason: string, nowMs: number) => void;
    onGestureInitializationFallback: (reason: string, nowMs: number) => void;
};

/** Workerを選んだ場合はtrueを返す。中断は代替初期化せず拒否し、終了を呼出元へ委ねる。 */
export async function initializeTrackerRuntimeEngine(
    options: TrackerRuntimeEngineInitializerOptions,
): Promise<boolean> {
    if (options.preferWorker && SincroTrackerWorkerClient.isSupported()) {
        try {
            await options.workerClient.init(
                options.poseTrackingEnabled,
                options.handTrackingEnabled,
                options.gestureTrackingEnabled,
                options.faceRoiTrackingEnabled,
                options.delegatePreference ?? "auto",
            );
            options.assertCurrent();
            return true;
        } catch (error) {
            // 利用者による終了は処理方式の障害ではないため、代替の初期化を始めない。
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            options.assertCurrent();
            frontendLogger.warn(
                "Sincro tracker worker initialization failed. Falling back to main-thread tracking.",
                { error },
            );
            options.onWorkerFallback(formatTrackerRuntimeErrorDetail(error));
        }
    } else if (options.preferWorker) {
        options.onWorkerFallback("worker_or_createImageBitmap_unavailable");
    }
    await initializeMainThreadTrackers(options);
    return false;
}

async function initializeMainThreadTrackers(
    options: TrackerRuntimeEngineInitializerOptions,
): Promise<void> {
    const delegatePreference = options.delegatePreference ?? "auto";
    await options.faceTracker.initVision(delegatePreference);
    options.assertCurrent();
    if (!options.poseTrackingEnabled) {
        return;
    }
    try {
        await options.poseTracker.initVision(delegatePreference);
    } catch (error) {
        options.assertCurrent();
        frontendLogger.warn(
            "Sincro PoseLandmarker initialization failed. Continuing with face-only tracking.",
            { error },
        );
        options.onPoseInitializationFallback(
            formatTrackerRuntimeErrorDetail(error),
            performance.now(),
        );
    }
    options.assertCurrent();
    if (!options.handTrackingEnabled) {
        return;
    }
    try {
        await options.handTracker.initVision(delegatePreference);
    } catch (error) {
        options.assertCurrent();
        frontendLogger.warn(
            "Sincro HandLandmarker initialization failed. Continuing without hand tracking.",
            { error },
        );
        options.onHandInitializationFallback(
            formatTrackerRuntimeErrorDetail(error),
            performance.now(),
        );
    }
    options.assertCurrent();
    if (!options.gestureTrackingEnabled) {
        return;
    }
    try {
        await options.gestureTracker.initVision(delegatePreference);
    } catch (error) {
        options.assertCurrent();
        frontendLogger.warn(
            "Sincro GestureRecognizer initialization failed. Continuing without gesture tracking.",
            { error },
        );
        options.onGestureInitializationFallback(
            formatTrackerRuntimeErrorDetail(error),
            performance.now(),
        );
    }
    options.assertCurrent();
}

export function formatTrackerRuntimeErrorDetail(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
