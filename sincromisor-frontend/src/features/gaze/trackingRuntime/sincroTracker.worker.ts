/**
 * Tracker Worker 内で Face / Pose / Hand / Gesture tracker を所有し、detect message を低次元 snapshot へ変換する境界。
 * Worker は MediaPipe instance と最新 pose だけを保持し、UI 更新、VRM 適用、motion-debug recorder の責務を持たない。
 */
import type { SincroFaceTracker } from "../faceTracking/sincroFaceTracker";
import type { SincroGestureTracker } from "../gestureTracking/sincroGestureTracker";
import type { SincroHandTracker } from "../handTracking/sincroHandTracker";
import type { SincroPoseTracker } from "../poseTracking/sincroPoseTracker";
import type { MediaPipeDelegatePreference } from "./mediaPipeDelegate";
import { createTrackerRuntimeMediaPipeRawResult } from "./mediaPipeRawResultSerializer";
import { installMediaPipeWorkerImportShim } from "./mediaPipeWorkerWasmShim";
import {
    buildWorkerLoadingMessage,
    detectWorkerGesturePass,
    detectWorkerHandPass,
    formatWorkerErrorDetail,
    loadWorkerTrackers,
    type WorkerTrackerInitOptions,
} from "./sincroTrackerWorkerPasses";
import { buildWorkerStoppedMessage } from "./sincroTrackerWorkerStoppedSnapshots";
import type {
    SincroTrackerWorkerDetectMessage,
    SincroTrackerWorkerInputMessage,
    SincroTrackerWorkerOutputMessage,
    SincroTrackerWorkerStatus,
} from "./sincroTrackerWorkerTypes";
import {
    createWorkerGestureDurationFields,
    measureWorkerTrackerFrame,
} from "./trackerRuntimeDurationMeasurement";

installMediaPipeWorkerImportShim(self);

let faceTracker: SincroFaceTracker | undefined;
let poseTracker: SincroPoseTracker | undefined;
let handTracker: SincroHandTracker | undefined;
let gestureTracker: SincroGestureTracker | undefined;

let activeDelegatePreference: MediaPipeDelegatePreference = "auto";
let poseInitialized = false;
let handInitialized = false;
let handInitializationFailureReason: string | undefined;
let gestureInitialized = false;
let gestureInitializationFailureReason: string | undefined;
let initializing: Promise<void> | undefined;
let latestPose: ReturnType<SincroPoseTracker["detect"]> | undefined;

function post(message: SincroTrackerWorkerOutputMessage): void {
    self.postMessage(message);
}

function postStatus(status: SincroTrackerWorkerStatus, message = "", loadTimeMs?: number): void {
    post({ type: "status", status, message, loadTimeMs });
}

async function initializeOptionalPasses(
    options: WorkerTrackerInitOptions,
    delegatePreference: MediaPipeDelegatePreference,
): Promise<void> {
    const needsPose =
        options.poseEnabled ||
        options.faceRoiEnabled ||
        options.handEnabled ||
        options.gestureEnabled;
    if (needsPose && !poseInitialized) await initializePose(delegatePreference);
    if (options.handEnabled && !handInitialized) await initializeHand(delegatePreference);
    if (options.gestureEnabled && !gestureInitialized) await initializeGesture(delegatePreference);
}

async function initialize(options: WorkerTrackerInitOptions): Promise<void> {
    const delegatePreference = options.delegatePreference ?? activeDelegatePreference;
    await ensureTrackers();
    if (initializing && delegatePreference === activeDelegatePreference) {
        await initializing;
        await initializeOptionalPasses(options, delegatePreference);
        return;
    }
    if (initializing && delegatePreference !== activeDelegatePreference) {
        // 委譲先の切替要求では直前の初期化完了を待ってから既存モデルを解放して再生成する。
        await initializing.catch(() => undefined);
        disposeInitializedModels();
    }
    activeDelegatePreference = delegatePreference;
    const startedAtMs = performance.now();
    postStatus("loading", buildWorkerLoadingMessage(options));
    const currentFaceTracker = faceTracker;
    if (!currentFaceTracker) {
        throw new Error("SincroFaceTracker is not loaded.");
    }
    initializing = (async () => {
        await currentFaceTracker.initVision(delegatePreference);
        await initializeOptionalPasses(options, delegatePreference);
    })();
    try {
        await initializing;
        postStatus("ready", "Sincro tracker worker ready", performance.now() - startedAtMs);
    } catch (error) {
        initializing = undefined;
        postStatus("unavailable", formatWorkerErrorDetail(error), performance.now() - startedAtMs);
        throw error;
    }
}

function disposeInitializedModels(): void {
    faceTracker?.dispose();
    poseTracker?.dispose();
    handTracker?.dispose();
    gestureTracker?.dispose();
    poseInitialized = false;
    handInitialized = false;
    handInitializationFailureReason = undefined;
    gestureInitialized = false;
    gestureInitializationFailureReason = undefined;
    initializing = undefined;
    latestPose = undefined;
}

async function initializePose(delegatePreference: MediaPipeDelegatePreference): Promise<void> {
    if (!poseTracker) {
        throw new Error("SincroPoseTracker is not loaded.");
    }
    await poseTracker.initVision(delegatePreference);
    poseInitialized = true;
}

async function initializeHand(delegatePreference: MediaPipeDelegatePreference): Promise<void> {
    if (!handTracker) {
        handInitializationFailureReason = "SincroHandTracker is not loaded.";
        return;
    }
    try {
        await handTracker.initVision(delegatePreference);
        handInitialized = true;
        handInitializationFailureReason = undefined;
    } catch (error) {
        handInitialized = false;
        handInitializationFailureReason = formatWorkerErrorDetail(error);
    }
}

async function initializeGesture(delegatePreference: MediaPipeDelegatePreference): Promise<void> {
    if (!gestureTracker) {
        gestureInitializationFailureReason = "SincroGestureTracker is not loaded.";
        return;
    }
    try {
        await gestureTracker.initVision(delegatePreference);
        gestureInitialized = true;
        gestureInitializationFailureReason = undefined;
    } catch (error) {
        gestureInitialized = false;
        gestureInitializationFailureReason = formatWorkerErrorDetail(error);
    }
}

async function ensureTrackers(): Promise<void> {
    if (faceTracker && poseTracker && handTracker && gestureTracker) return;
    const loaded = await loadWorkerTrackers();
    faceTracker = loaded.faceTracker;
    poseTracker = loaded.poseTracker;
    handTracker = loaded.handTracker;
    gestureTracker = loaded.gestureTracker;
}

async function detect(message: SincroTrackerWorkerDetectMessage): Promise<void> {
    try {
        const measured = await measureWorkerTrackerFrame({
            initialize: () =>
                initialize({
                    poseEnabled: message.poseEnabled,
                    handEnabled: message.handEnabled,
                    gestureEnabled: message.gestureEnabled,
                    faceRoiEnabled: message.faceRoiEnabled,
                }),
            detect: () => detectInitializedFrame(message),
        });
        const { face, faceRoi, pose, hand, gesture, mediapipe } = measured.result;
        post({
            type: "result",
            requestId: message.requestId,
            face,
            faceRoi,
            pose,
            hand,
            gesture,
            ...(mediapipe === undefined ? {} : { mediapipe }),
            ...createWorkerGestureDurationFields(gesture),
            workerTimeMs: measured.workerTimeMs,
        });
    } finally {
        // ImageBitmap ownership is transferred to the Worker. Closing it here keeps camera frame
        // transfer from accumulating GPU-backed resources during long sincro sessions.
        message.frame.close();
    }
}

function detectInitializedFrame(message: SincroTrackerWorkerDetectMessage) {
    if (!faceTracker || !poseTracker || !handTracker || !gestureTracker) {
        throw new Error("Sincro tracker worker is not initialized.");
    }
    postStatus("running");
    const pose =
        message.poseEnabled && poseInitialized
            ? poseTracker.detect(message.frame, message.timestampMs)
            : undefined;
    if (pose !== undefined) latestPose = pose;
    const roiPose = pose ?? latestPose;
    const face = faceTracker.detect(message.frame, message.timestampMs);
    const faceRoi =
        message.faceRoiEnabled && roiPose !== undefined && !roiPose.degradedToFaceOnly
            ? faceTracker.detectWithRoi(message.frame, roiPose, message.timestampMs)
            : undefined;
    const hand = detectWorkerHandPass({
        message,
        pose: roiPose,
        handTracker,
        handInitialized,
        handInitializationFailureReason,
    });
    const gesture = detectWorkerGesturePass({
        message,
        hand,
        gestureTracker,
        gestureInitialized,
        gestureInitializationFailureReason,
    });
    const mediapipe = createTrackerRuntimeMediaPipeRawResult({
        pose: poseTracker.getLastRawResult(),
        hand: handTracker.getLastRawResult(),
        face: faceTracker.getLastRawResult(),
        gesture: gestureTracker.getLastRawResult(),
        timing: {
            mediaTimeMs: message.timestampMs,
            videoWidth: message.frame.width,
            videoHeight: message.frame.height,
        },
    });
    return { face, faceRoi, pose, hand, gesture, mediapipe };
}

self.onmessage = (event: MessageEvent<SincroTrackerWorkerInputMessage>) => {
    const data = event.data;
    if (!data?.type) return;
    if (data.type === "init") {
        initialize({
            poseEnabled: data.poseEnabled,
            handEnabled: data.handEnabled,
            gestureEnabled: data.gestureEnabled,
            faceRoiEnabled: data.faceRoiEnabled,
            delegatePreference: data.delegatePreference ?? "auto",
        }).catch((error) => {
            post({ type: "error", message: formatWorkerErrorDetail(error) });
        });
        return;
    }
    if (data.type === "detect") {
        detect(data).catch((error) => {
            post({
                type: "error",
                requestId: data.requestId,
                message: formatWorkerErrorDetail(error),
            });
        });
        return;
    }
    if (data.type === "stop") {
        post(
            buildWorkerStoppedMessage({
                trackers: { faceTracker, poseTracker, handTracker, gestureTracker },
                reason: data.reason,
                nowMs: data.nowMs,
            }),
        );
        return;
    }
    if (data.type === "dispose") {
        disposeInitializedModels();
        close();
    }
};
