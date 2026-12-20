/**
 * replay playback の timer cadence・step scheduling・VRM 描画準備待ちゲートを管理する。
 * 実 frame apply や parser は所有せず、clear により stop / 切替後の遅延 callback 漏れを防ぐ。
 */
import type { MotionDebugSceneRuntime } from "./motionDebugSceneRuntime";
import type {
    MotionDebugReplayFrameResult,
    MotionDebugReplayState,
    MotionDebugStatus,
} from "./types";

type MotionDebugReplayTimerParams = {
    frameCount: () => number;
    frameMediaTimeMs: (frameIndex: number) => number | undefined;
    stepReplay: (frameIndex: number) => MotionDebugReplayFrameResult;
    stopReplay: () => MotionDebugReplayState;
    setStatus: (status: MotionDebugStatus, message: string) => void;
    renderSnapshot: () => void;
};

export class MotionDebugReplayTimer {
    private timerId?: number;
    private pendingSceneToken = 0;

    constructor(private readonly params: MotionDebugReplayTimerParams) {}

    scheduleNextFrame(currentFrameIndex: number): void {
        const nextFrameIndex = currentFrameIndex + 1;
        if (nextFrameIndex >= this.params.frameCount()) {
            this.params.stopReplay();
            return;
        }
        const currentMediaTimeMs = this.params.frameMediaTimeMs(currentFrameIndex);
        const nextMediaTimeMs = this.params.frameMediaTimeMs(nextFrameIndex);
        const delayMs =
            currentMediaTimeMs === undefined || nextMediaTimeMs === undefined
                ? 0
                : Math.max(0, nextMediaTimeMs - currentMediaTimeMs);
        this.timerId = window.setTimeout(() => {
            const result = this.params.stepReplay(nextFrameIndex);
            this.updateReplayStatus(result, true);
            this.params.renderSnapshot();
            if (result.ok) {
                this.scheduleNextFrame(result.frameIndex);
            }
        }, delayMs);
    }

    /** 描画器と初回モデルの準備が未完了なら完了後に再生を遅延実行し、準備中の取消し・失敗を安全に扱う。 */
    deferUntilSceneReady(params: {
        scene: MotionDebugSceneRuntime | undefined;
        mode: NonNullable<MotionDebugReplayState["mode"]>;
        frameIndex: number | undefined;
        stopActiveRuntime: (reason: string) => void;
        onReady: () => void;
    }): MotionDebugReplayFrameResult | undefined {
        const { scene, mode, frameIndex, stopActiveRuntime, onReady } = params;
        if (scene?.isReady?.() !== false) return undefined;
        const sceneError = scene.getSceneError?.();
        if (sceneError !== undefined) {
            const message = formatReplaySceneError(sceneError);
            this.params.setStatus("error", message);
            this.params.renderSnapshot();
            return { ok: false, mode, frameIndex, code: "renderer_init_failed", message };
        }
        // 既存のライブ入力・待機タイマーを止めたあとで待機トークンを採番する。
        stopActiveRuntime("motion_debug_replay_waiting_scene");
        const token = ++this.pendingSceneToken;
        const waitingMessage = "VRM 描画の準備完了を待機しています";
        this.params.setStatus("loading", waitingMessage);
        this.params.renderSnapshot();
        void scene.ready?.then(
            () => {
                if (token !== this.pendingSceneToken) return;
                onReady();
            },
            (error: unknown) => {
                if (token !== this.pendingSceneToken) return;
                this.params.setStatus("error", formatReplaySceneError(error));
                this.params.renderSnapshot();
            },
        );
        return { ok: false, mode, frameIndex, code: "renderer_not_ready", message: waitingMessage };
    }

    clear(): void {
        this.pendingSceneToken += 1;
        if (this.timerId === undefined) {
            return;
        }
        window.clearTimeout(this.timerId);
        this.timerId = undefined;
    }

    updateReplayStatus(result: MotionDebugReplayFrameResult, autoplay: boolean): void {
        if (!result.ok) {
            this.params.setStatus("error", result.message);
            return;
        }
        this.params.setStatus(
            "running",
            autoplay
                ? `replay 再生中 ${result.frameIndex + 1}/${this.params.frameCount()}`
                : `replay frame ${result.frameIndex}`,
        );
    }
}

function formatReplaySceneError(error: unknown): string {
    if (error instanceof Error && error.message.trim().length > 0) {
        return `VRM 描画の初期化に失敗しました: ${error.message}`;
    }
    return "VRM 描画の初期化に失敗しました";
}
