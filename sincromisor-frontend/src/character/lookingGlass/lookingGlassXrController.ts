import { LookingGlassConfig } from "@lookingglass/webxr";
import type { WebGLRenderer } from "three";
import { frontendLogger } from "../../shared/logging/appLogger";
import {
    disableExternalCanvasPointerEvents,
    restoreExternalCanvasPointerEvents,
} from "./lookingGlassCanvasPointerEvents";
import {
    applyDefaultLookingGlassViewAngles,
    initializeLookingGlassPolyfill,
} from "./lookingGlassPolyfillLifecycle";
import { bindLookingGlassInput } from "./lookingGlassSessionInput";
import type { LookingGlassStateEventDetail } from "./lookingGlassWebXrState";

/** 開始要求からセッション終了まで、同じ描画器で並行して別のセッションを作らない。 */
type SessionAttempt = {
    starting: boolean;
    stopRequested: boolean;
    ended: boolean;
    closing: boolean;
    session?: XRSession;
    sessionEnd?: Promise<void>;
    button?: HTMLButtonElement;
};

/** Looking GlassのXRセッション、通常表示との切り替え、視点操作を管理する。 */
export class LookingGlassXRController {
    private readonly renderer: WebGLRenderer;
    private readonly startButtonSelector: string;
    private releaseInput?: () => void;
    private polyfillInitialized = false;
    private polyfillSessionWarmupDone = false;
    private pendingPolyfillReinitAfterSessionEnd = false;
    private attempt?: SessionAttempt;
    private lastState: LookingGlassStateEventDetail["state"] = "idle";
    private readonly windowBindings: ReadonlyArray<[string, EventListener]>;
    constructor(renderer: WebGLRenderer, startButtonSelector: string = "button#startLookingGlass") {
        this.renderer = renderer;
        this.startButtonSelector = startButtonSelector;
        this.windowBindings = [
            ["sincro:looking-glass-config-updated", this.handleConfigUpdated],
            ["sincro:looking-glass-start-request", this.handleExternalStartRequest],
            ["sincro:looking-glass-stop-request", this.handleExternalStopRequest],
        ];
        for (const [event, listener] of this.windowBindings)
            window.addEventListener(event, listener);
    }

    /** シーン破棄時にウィンドウ購読を解除し、進行中セッションがあれば終了する。 */
    dispose(): void {
        for (const [event, listener] of this.windowBindings) {
            window.removeEventListener(event, listener);
        }
        void this.stop();
    }

    attachToStartButton(): void {
        // 旧診断画面のボタンがある場合も、設定パネルと同じ開始処理を使う。
        const startButton = document.querySelector<HTMLButtonElement>(this.startButtonSelector);
        if (!startButton || startButton.dataset.sincroLookingGlassBound === "1") return;
        startButton.dataset.sincroLookingGlassBound = "1";

        startButton.addEventListener("click", () => {
            void this.start(startButton);
        });
        this.emitState({ state: "idle" });
    }

    /** 開始を取り消す。取得や描画器への登録が待機中なら、その完了後にセッションを終了する。 */
    async stop(): Promise<void> {
        const attempt = this.attempt;
        if (!attempt || attempt.closing || this.lastState === "stopping") return;
        attempt.stopRequested = true;
        this.emitState({ state: "stopping" });
        if (!attempt.starting) await this.closeAttempt(attempt);
    }

    /** 前の開始・終了処理が完了するまで重複開始を受け付けない。 */
    async start(startButton?: HTMLButtonElement): Promise<void> {
        if (this.attempt) return;
        const attempt: SessionAttempt = {
            starting: true,
            stopRequested: false,
            ended: false,
            closing: false,
            button: startButton,
        };
        this.attempt = attempt;
        if (startButton) startButton.disabled = true;
        let failure: { error: unknown } | undefined;
        try {
            await this.prepareSessionStart();
            if (attempt.stopRequested) return;
            const session = await this.requestLookingGlassSession();
            attempt.session = session;
            attempt.sessionEnd = new Promise<void>((resolve) => {
                session.addEventListener(
                    "end",
                    () => {
                        this.handleSessionEnd(attempt);
                        resolve();
                    },
                    { once: true },
                );
            });
            if (attempt.stopRequested) return;
            this.renderer.xr.enabled = true;
            // Three.jsはsetSessionの途中でも描画器を変更するため、停止時は登録処理の完了を待ってから終了する。
            await this.renderer.xr.setSession(session);
            if (attempt.stopRequested || attempt.ended) return;
            this.activateLookingGlassSession();
        } catch (error) {
            if (!attempt.stopRequested && !attempt.ended) failure = { error };
        } finally {
            attempt.starting = false;
            if (attempt.stopRequested || attempt.ended || failure) {
                await this.closeAttempt(attempt, failure);
            }
        }
    }

    private async prepareSessionStart(): Promise<void> {
        if (this.lastState === "error" || this.lastState === "recovering") {
            this.emitState({
                state: "recovering",
                code: "retry_after_error",
                message: "retrying Looking Glass session start",
            });
        }
        this.emitState({ state: "starting" });
        this.ensurePolyfill();
        applyDefaultLookingGlassViewAngles();

        if (!("xr" in navigator) || !navigator.xr) {
            throw new Error("WebXR API is not available in this browser.");
        }
        await this.ensurePolyfillSessionWarmup();
    }

    private async requestLookingGlassSession(): Promise<XRSession> {
        const xrSession = await navigator.xr?.requestSession("immersive-vr", {
            optionalFeatures: ["local-floor"],
        });
        if (!xrSession) throw new Error("WebXR API is not available in this browser.");
        return xrSession;
    }

    /** 旧セッションの終了通知は無視し、開始待ちの終了は開始処理側で回収する。 */
    private handleSessionEnd(attempt: SessionAttempt): void {
        if (this.attempt !== attempt) return;
        attempt.ended = true;
        if (attempt.starting) {
            this.emitState({ state: "stopping" });
        } else if (!attempt.closing) {
            this.finishAttempt(attempt);
        }
    }

    /** 終了完了まで所有権を保持し、終了に失敗した場合は再度の停止を可能にする。 */
    private async closeAttempt(
        attempt: SessionAttempt,
        failure?: { error: unknown },
    ): Promise<void> {
        attempt.closing = true;
        if (failure && attempt.session && !attempt.ended) this.emitState({ state: "stopping" });
        try {
            if (attempt.session && !attempt.ended) await attempt.session.end();
            // 描画器がendイベントで解放する内部状態も、次の開始前に確実に片付ける。
            await attempt.sessionEnd;
        } catch (error) {
            if (!attempt.ended) {
                frontendLogger.error("Failed to stop Looking Glass WebXR session.", { error });
                this.emitState({
                    state: "error",
                    code: "session_stop_failed",
                    message: error instanceof Error ? error.message : String(error),
                });
                return;
            }
        } finally {
            attempt.closing = false;
        }
        this.finishAttempt(attempt, failure);
    }

    /** 通常のプレビューへ復帰し、次の開始で最新設定を適用できる状態へ戻す。 */
    private finishAttempt(attempt: SessionAttempt, failure?: { error: unknown }): void {
        this.releaseInput?.();
        this.releaseInput = undefined;
        this.renderer.xr.enabled = false;
        this.renderer.domElement.style.display = "";
        restoreExternalCanvasPointerEvents(this.renderer.domElement);
        if (attempt.button) attempt.button.disabled = false;
        if (this.pendingPolyfillReinitAfterSessionEnd) {
            this.pendingPolyfillReinitAfterSessionEnd = false;
            this.markPolyfillReinitReady();
        }
        this.attempt = undefined;
        if (attempt.stopRequested) {
            this.emitState({ state: "idle" });
        } else if (failure) {
            this.handleSessionStartError(failure.error);
        } else if (attempt.ended) {
            this.emitState({
                state: "recovering",
                code: "session_ended",
                message: "session ended; ready to retry",
            });
        }
    }

    private activateLookingGlassSession(): void {
        // Looking Glass セッション中は通常キャンバスを隠し、既存 UX（legacy）に寄せる。
        this.renderer.domElement.style.display = "none";
        disableExternalCanvasPointerEvents(this.renderer.domElement);
        frontendLogger.info("Looking Glass WebXR session started.");
        this.releaseInput?.();
        this.releaseInput = bindLookingGlassInput(LookingGlassConfig);
        this.emitState({ state: "active" });
    }

    private handleSessionStartError(error: unknown): void {
        frontendLogger.error("Failed to start Looking Glass WebXR session.", { error });
        const message = error instanceof Error ? error.message : String(error);
        const code = message.includes("WebXR API is not available")
            ? "webxr_unavailable"
            : "session_start_failed";
        this.emitState({ state: "error", code, message });
    }

    private ensurePolyfill(): void {
        if (this.polyfillInitialized) {
            return;
        }
        try {
            initializeLookingGlassPolyfill();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.emitState({ state: "error", code: "polyfill_init_failed", message });
            throw error;
        }
        this.polyfillInitialized = true;
    }

    private async ensurePolyfillSessionWarmup(): Promise<void> {
        if (this.polyfillSessionWarmupDone) {
            return;
        }
        if (!navigator.xr) {
            return;
        }
        // @lookingglass/webxr polyfill は初回 immersive session の前に
        // isSessionSupported(...) か inline session 要求を一度通す必要がある。
        // native 実装では不要だが、polyfill 環境で「1回目だけ失敗」を避けるために実施する。
        try {
            await navigator.xr.isSessionSupported("immersive-vr");
            this.polyfillSessionWarmupDone = true;
        } catch {
            // isSessionSupported が失敗しても requestSession 側で最終エラーを出す。
            // ここでは polyfill 制約回避のベストエフォートとして扱う。
        }
    }

    private emitState(detail: LookingGlassStateEventDetail): void {
        // AppController 側で tracker 更新と UI 用 event へ再構成するため、window custom event で橋渡しする。
        this.lastState = detail.state;
        window.dispatchEvent(
            new CustomEvent<LookingGlassStateEventDetail>("sincro:looking-glass-state", { detail }),
        );
    }

    private readonly handleConfigUpdated = (): void => {
        // セッション実行中は現在の polyfill を維持し、終了後の再起動で適用する。
        if (this.attempt) {
            this.pendingPolyfillReinitAfterSessionEnd = true;
            return;
        }
        // 次回 start() で runtime config を再読込して polyfill を再初期化できるようにする。
        this.markPolyfillReinitReady();
    };

    private markPolyfillReinitReady(): void {
        if (!this.polyfillInitialized && !this.polyfillSessionWarmupDone) {
            return;
        }
        this.polyfillInitialized = false;
        this.polyfillSessionWarmupDone = false;
        // AppController 側で config status を「次回セッション反映可能」に再評価するトリガ。
        window.dispatchEvent(new CustomEvent("sincro:looking-glass-polyfill-reinit-ready"));
    }

    private readonly handleExternalStartRequest = (): void => {
        void this.start();
    };

    private readonly handleExternalStopRequest = (): void => {
        void this.stop();
    };
}
