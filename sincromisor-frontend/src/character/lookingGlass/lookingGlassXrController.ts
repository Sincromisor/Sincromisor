import { LookingGlassConfig } from "@lookingglass/webxr";
import { frontendLogger } from "../../shared/logging/appLogger";
import {
    disableExternalCanvasPointerEvents,
    restoreExternalCanvasPointerEvents,
} from "./lookingGlassCanvasPointerEvents";
import {
    applyDefaultLookingGlassViewAngles,
    initializeLookingGlassPolyfill,
    isLookingGlassPolyfillActivated,
    requestLookingGlassXrSession,
    warmupLookingGlassPolyfillSession,
} from "./lookingGlassPolyfillLifecycle";
import { bindLookingGlassInput } from "./lookingGlassSessionInput";
import { bindLookingGlassViewport } from "./lookingGlassView";
import {
    bindLookingGlassVrButtonIntercept,
    createLookingGlassSessionAttempt,
    isStandardXrSessionActive,
    type LookingGlassSessionAttempt,
    type LookingGlassXrRenderer,
} from "./lookingGlassVrButtonBridge";
import {
    buildLookingGlassStartErrorDetail,
    dispatchLookingGlassStateEvent,
    type LookingGlassStateEventDetail,
} from "./lookingGlassWebXrState";
import { recoverRendererAfterEndedXrSession } from "./lookingGlassXrBaseLayer";

/** Looking GlassのXRセッション、通常表示との切り替え、視点操作を管理する。 */
export class LookingGlassXRController {
    private readonly renderer: LookingGlassXrRenderer;
    private readonly startButtonSelector: string;
    private releaseInput?: () => void;
    private readonly releaseVrButtonIntercept: () => void;
    private polyfillInitialized = false;
    private polyfillSessionWarmupDone = false;
    private pendingPolyfillReinitAfterSessionEnd = false;
    private disposed = false;
    private attempt?: LookingGlassSessionAttempt;
    private lastState: LookingGlassStateEventDetail["state"] = "idle";
    private readonly windowBindings: ReadonlyArray<[string, EventListener]>;
    constructor(
        renderer: LookingGlassXrRenderer,
        startButtonSelector: string = "button#startLookingGlass",
    ) {
        this.renderer = renderer;
        this.startButtonSelector = startButtonSelector;
        this.windowBindings = [
            ["sincro:looking-glass-config-updated", this.handleConfigUpdated],
            ["sincro:looking-glass-start-request", this.handleExternalStartRequest],
            ["sincro:looking-glass-stop-request", this.handleExternalStopRequest],
        ];
        for (const [event, listener] of this.windowBindings)
            window.addEventListener(event, listener);
        // ポリフィル初期化後は navigator.xr が置き換わるため、シーン再生成後も VRButton を同一制御へ集約する。
        this.releaseVrButtonIntercept = bindLookingGlassVrButtonIntercept({
            shouldIntercept: () => isLookingGlassPolyfillActivated(),
            onToggle: () => void (this.attempt ? this.stop() : this.start()),
        });
    }

    /** シーン破棄時にウィンドウ購読とVRButton橋渡しを解除し、進行中セッションがあれば終了する。 */
    dispose(): void {
        this.disposed = true;
        this.releaseVrButtonIntercept();
        for (const [event, listener] of this.windowBindings)
            window.removeEventListener(event, listener);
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

    /** 進行中の開始・終了処理を含めてセッション終了完了まで待ち、解放失敗時は例外を送出する。 */
    async stopAndVerifyEnded(): Promise<void> {
        await this.stop();
        if (this.attempt?.sessionEnd) await this.attempt.sessionEnd;
        if (this.attempt) throw new Error("Looking Glass WebXR session did not finish closing.");
    }

    /** 開始を取り消す。取得や描画器への登録が待機中なら、その完了後にセッションを終了する。 */
    async stop(): Promise<void> {
        const attempt = this.attempt;
        if (!attempt || attempt.closing || this.lastState === "stopping") return;
        attempt.stopRequested = true;
        this.emitState({ state: "stopping" });
        if (!attempt.starting) await this.closeAttempt(attempt);
    }

    /** 前の開始・終了処理や標準VRセッションが完了するまで重複開始を受け付けない。 */
    async start(startButton?: HTMLButtonElement): Promise<void> {
        if (this.disposed || this.attempt) return;
        if (this.rejectIfStandardVrActive()) return;
        const attempt = createLookingGlassSessionAttempt(startButton);
        this.attempt = attempt;
        if (startButton) startButton.disabled = true;
        let failure: { error: unknown } | undefined;
        try {
            await this.runStartAttempt(attempt);
        } catch (error) {
            if (!attempt.stopRequested && !attempt.ended) failure = { error };
        } finally {
            attempt.starting = false;
            if (attempt.stopRequested || attempt.ended || failure) {
                await this.closeAttempt(attempt, failure);
            }
        }
    }

    private rejectIfStandardVrActive(): boolean {
        if (!isStandardXrSessionActive(this.renderer)) return false;
        this.emitState({
            state: "error",
            code: "session_start_failed",
            message: "Standard WebXR session is active; end it before starting Looking Glass.",
        });
        return true;
    }

    private async runStartAttempt(attempt: LookingGlassSessionAttempt): Promise<void> {
        await this.prepareSessionStart();
        if (attempt.stopRequested) return;
        const session = await requestLookingGlassXrSession();
        this.attachSessionLifecycle(attempt, session);
        if (attempt.stopRequested || attempt.ended) return;
        await this.registerSessionOnRenderer(session);
        if (attempt.ended) recoverRendererAfterEndedXrSession(this.renderer);
        if (attempt.stopRequested || attempt.ended) return;
        bindLookingGlassViewport(session, this.renderer.xr.getBaseLayer?.());
        this.activateLookingGlassSession();
    }

    private attachSessionLifecycle(attempt: LookingGlassSessionAttempt, session: XRSession): void {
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
    }

    private async registerSessionOnRenderer(session: XRSession): Promise<void> {
        if (!this.renderer.xr.setSession) {
            throw new Error("Renderer XR manager does not support setSession.");
        }
        this.renderer.xr.enabled = true;
        // Three.jsはsetSessionの途中でも描画器を変更するため、停止時は登録処理の完了を待ってから終了する。
        await this.renderer.xr.setSession(session);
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

    /** 旧セッションの終了通知は無視し、開始待ちの終了は開始処理側で回収する。 */
    private handleSessionEnd(attempt: LookingGlassSessionAttempt): void {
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
        attempt: LookingGlassSessionAttempt,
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
    private finishAttempt(attempt: LookingGlassSessionAttempt, failure?: { error: unknown }): void {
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
        this.emitState(buildLookingGlassStartErrorDetail(error));
    }

    private ensurePolyfill(): void {
        if (this.polyfillInitialized) return;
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
        if (this.polyfillSessionWarmupDone) return;
        if (await warmupLookingGlassPolyfillSession()) this.polyfillSessionWarmupDone = true;
    }

    private emitState(detail: LookingGlassStateEventDetail): void {
        this.lastState = detail.state;
        dispatchLookingGlassStateEvent(detail);
    }

    private readonly handleConfigUpdated = (): void => {
        if (this.attempt) {
            this.pendingPolyfillReinitAfterSessionEnd = true;
            return;
        }
        this.markPolyfillReinitReady();
    };
    private markPolyfillReinitReady(): void {
        if (!this.polyfillInitialized && !this.polyfillSessionWarmupDone) return;
        this.polyfillInitialized = false;
        this.polyfillSessionWarmupDone = false;
        window.dispatchEvent(new CustomEvent("sincro:looking-glass-polyfill-reinit-ready"));
    }
    private readonly handleExternalStartRequest = (): void => void this.start();
    private readonly handleExternalStopRequest = (): void => void this.stop();
}
