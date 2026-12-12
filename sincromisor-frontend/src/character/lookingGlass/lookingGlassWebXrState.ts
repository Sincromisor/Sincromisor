export type LookingGlassStateEventDetail = {
    state: "idle" | "starting" | "stopping" | "recovering" | "active" | "error";
    code?:
        | "button_not_found"
        | "webxr_unavailable"
        | "session_start_failed"
        | "session_stop_failed"
        | "polyfill_init_failed"
        | "retry_after_error"
        | "session_ended";
    message?: string;
};

/** 開始失敗エラーから状態通知用のコードとメッセージを組み立てる。 */
export function buildLookingGlassStartErrorDetail(error: unknown): LookingGlassStateEventDetail {
    const message = error instanceof Error ? error.message : String(error);
    const code = message.includes("WebXR API is not available")
        ? "webxr_unavailable"
        : "session_start_failed";
    return { state: "error", code, message };
}

/** Looking Glass の状態変化を window カスタムイベントとして通知する。 */
export function dispatchLookingGlassStateEvent(detail: LookingGlassStateEventDetail): void {
    window.dispatchEvent(
        new CustomEvent<LookingGlassStateEventDetail>("sincro:looking-glass-state", { detail }),
    );
}
