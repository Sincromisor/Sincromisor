/** Tracker Workerの通信と待機結果を所有し、終了時は待機も中断して呼出元へ返す。 */
import { frontendLogger } from "../../../shared/logging/appLogger";
import type { SincroFaceMotionSnapshot } from "../faceTracking/sincroFaceMotionSnapshot";
import type { SincroGestureMotionSnapshot } from "../gestureTracking/sincroGestureMotionSnapshot";
import type { SincroHandMotionSnapshot } from "../handTracking/sincroHandMotionSnapshot";
import type { SincroPoseMotionSnapshot } from "../poseTracking/sincroPoseMotionSnapshot";
import type { MediaPipeDelegatePreference } from "./mediaPipeDelegate";
import type { TrackerRuntimeMediaPipeRawResult } from "./mediaPipeRawResultSerializer";
import type {
    SincroTrackerWorkerOutputMessage,
    SincroTrackerWorkerStats,
    SincroTrackerWorkerStatus,
} from "./sincroTrackerWorkerTypes";

type DetectResult = {
    face: SincroFaceMotionSnapshot;
    faceRoi?: SincroFaceMotionSnapshot;
    pose?: SincroPoseMotionSnapshot;
    hand?: SincroHandMotionSnapshot;
    gesture?: SincroGestureMotionSnapshot;
    mediapipe?: TrackerRuntimeMediaPipeRawResult;
    stats: SincroTrackerWorkerStats;
};
type PendingDetect = {
    requestId: number;
    sentAtMs: number;
    resolve: (result: DetectResult) => void;
    reject: (reason: Error) => void;
};
const DEFAULT_STATS: SincroTrackerWorkerStats = {
    mode: "worker",
    status: "idle",
    transferTimeMs: 0,
    workerRoundTripMs: 0,
    loadTimeMs: 0,
    droppedFrames: 0,
};

/** Workerの通信・終了を所有し、推論結果をUI/VRMから隔離して呼出元へ返す。 */
export class SincroTrackerWorkerClient {
    private worker?: Worker;
    private initPromise?: Promise<void>;
    private pendingInitResolve?: () => void;
    private pendingInitReject?: (reason: Error) => void;
    private pendingDetect?: PendingDetect;
    private requestId = 0;
    private stats: SincroTrackerWorkerStats = { ...DEFAULT_STATS };
    private readonly onStatsChanged: (stats: SincroTrackerWorkerStats) => void;
    constructor(onStatsChanged: (stats: SincroTrackerWorkerStats) => void = () => {}) {
        this.onStatsChanged = onStatsChanged;
    }

    static isSupported(): boolean {
        return typeof Worker !== "undefined" && typeof createImageBitmap === "function";
    }

    /** readyまで共有して待機する。disposeはAbortError、Worker障害は元のエラーで拒否する。 */
    async init(
        poseEnabled: boolean,
        handEnabled: boolean,
        gestureEnabled: boolean,
        faceRoiEnabled: boolean,
        delegatePreference: MediaPipeDelegatePreference = "auto",
    ): Promise<void> {
        if (!SincroTrackerWorkerClient.isSupported()) {
            throw new Error("Sincro tracker worker is not supported in this browser.");
        }
        this.ensureWorker();
        const message = {
            type: "init",
            poseEnabled,
            handEnabled,
            gestureEnabled,
            faceRoiEnabled,
            delegatePreference,
        } as const;
        if (!this.initPromise) {
            this.stats = { ...this.stats, status: "loading", fallbackReason: undefined };
            this.publishStats();
            this.initPromise = new Promise<void>((resolve, reject) => {
                this.pendingInitResolve = resolve;
                this.pendingInitReject = reject;
            });
            this.worker?.postMessage(message);
        } else if (poseEnabled || handEnabled || gestureEnabled || faceRoiEnabled) {
            this.worker?.postMessage(message);
        }
        await this.initPromise;
    }

    async detect(
        frame: ImageBitmap,
        timestampMs: number,
        poseEnabled: boolean,
        handEnabled: boolean,
        gestureEnabled: boolean,
        faceRoiEnabled: boolean,
        transferTimeMs: number,
    ): Promise<DetectResult> {
        if (!this.worker) {
            frame.close();
            throw new Error("Sincro tracker worker is not running.");
        }
        if (this.pendingDetect) {
            frame.close();
            this.stats = {
                ...this.stats,
                droppedFrames: this.stats.droppedFrames + 1,
            };
            this.publishStats();
            throw new Error("Sincro tracker worker is still processing the previous frame.");
        }

        const requestId = this.requestId + 1;
        this.requestId = requestId;
        return new Promise<DetectResult>((resolve, reject) => {
            this.pendingDetect = {
                requestId,
                sentAtMs: performance.now(),
                resolve,
                reject,
            };
            this.stats = {
                ...this.stats,
                status: "running",
                transferTimeMs,
            };
            this.publishStats();
            this.worker?.postMessage(
                {
                    type: "detect",
                    requestId,
                    frame,
                    timestampMs,
                    poseEnabled,
                    handEnabled,
                    gestureEnabled,
                    faceRoiEnabled,
                },
                [frame],
            );
        });
    }

    stop(reason?: string): void {
        this.pendingDetect?.reject(new Error(reason ?? "Sincro tracker worker stopped."));
        this.pendingDetect = undefined;
        this.worker?.postMessage({
            type: "stop",
            reason,
            nowMs: performance.now(),
        });
        this.stats = {
            ...this.stats,
            status: "idle",
        };
        this.publishStats();
    }

    /** 初期化・推論の待機を中断してからWorkerを終了し、再開始を妨げない。 */
    dispose(): void {
        const cancelled = new DOMException("Sincro tracker worker disposed", "AbortError");
        this.pendingInitReject?.(cancelled);
        this.pendingDetect?.reject(cancelled);
        this.worker?.postMessage({ type: "dispose" });
        this.worker?.terminate();
        this.worker = undefined;
        this.initPromise = undefined;
        this.pendingInitResolve = undefined;
        this.pendingInitReject = undefined;
        this.pendingDetect = undefined;
        this.stats = { ...DEFAULT_STATS };
        this.publishStats();
    }

    getStats(): SincroTrackerWorkerStats {
        return { ...this.stats };
    }

    private ensureWorker(): void {
        if (this.worker) {
            return;
        }
        let worker: Worker;
        try {
            worker = new Worker(new URL("./sincroTracker.worker.ts", import.meta.url), {
                type: "module",
            });
        } catch (error) {
            frontendLogger.diagnostics.state("tracker_worker", "unavailable");
            throw error;
        }
        this.worker = worker;
        // 終了したWorkerの後着通知を、新しい初期化待機へ渡さない。
        worker.onmessage = (event: MessageEvent<SincroTrackerWorkerOutputMessage>) => {
            if (this.worker === worker) this.handleWorkerMessage(event.data);
        };
        worker.onerror = (event: ErrorEvent) => {
            if (this.worker !== worker) return;
            this.handleWorkerFailure(new Error(event.message));
        };
    }

    private handleWorkerMessage(message: SincroTrackerWorkerOutputMessage): void {
        if (message.type === "status") {
            this.applyStatus(message.status, message.message, message.loadTimeMs);
            if (message.status === "ready") {
                this.pendingInitResolve?.();
                this.pendingInitResolve = undefined;
                this.pendingInitReject = undefined;
            }
            if (message.status === "unavailable") {
                this.handleWorkerFailure(
                    new Error(message.message ?? "Sincro tracker worker unavailable."),
                );
            }
            return;
        }
        if (message.type === "result") {
            const pending = this.pendingDetect;
            if (!pending || pending.requestId !== message.requestId) {
                this.stats = {
                    ...this.stats,
                    droppedFrames: this.stats.droppedFrames + 1,
                };
                this.publishStats();
                return;
            }
            this.pendingDetect = undefined;
            this.stats = {
                ...this.stats,
                status: "running",
                workerRoundTripMs: performance.now() - pending.sentAtMs,
                workerTimeMs: message.workerTimeMs,
                gestureInferenceTimeMs: message.gestureInferenceTimeMs,
                fallbackReason: undefined,
            };
            this.publishStats();
            pending.resolve({
                face: message.face,
                faceRoi: message.faceRoi,
                pose: message.pose,
                hand: message.hand,
                gesture: message.gesture,
                mediapipe: message.mediapipe,
                stats: this.getStats(),
            });
            return;
        }
        if (message.type === "stopped") {
            this.stats = {
                ...this.stats,
                status: "idle",
            };
            this.publishStats();
            return;
        }
        this.handleWorkerFailure(new Error(message.message));
    }

    private applyStatus(
        status: SincroTrackerWorkerStatus,
        message = "",
        loadTimeMs?: number,
    ): void {
        this.stats = {
            ...this.stats,
            status,
            loadTimeMs: loadTimeMs ?? this.stats.loadTimeMs,
            fallbackReason: status === "unavailable" ? message : this.stats.fallbackReason,
        };
        this.publishStats();
    }

    private handleWorkerFailure(error: Error): void {
        this.pendingInitReject?.(error);
        this.pendingDetect?.reject(error);
        this.pendingInitResolve = undefined;
        this.pendingInitReject = undefined;
        this.pendingDetect = undefined;
        this.initPromise = undefined;
        this.stats = {
            ...this.stats,
            mode: "fallback",
            status: "fallback",
            fallbackReason: error.message,
        };
        this.publishStats();
    }

    private publishStats(): void {
        // 推論結果やfallbackReasonの本文を送らず、状態変化だけを集約する。
        frontendLogger.diagnostics.state("tracker_worker", this.stats.status);
        this.onStatsChanged(this.getStats());
    }
}
