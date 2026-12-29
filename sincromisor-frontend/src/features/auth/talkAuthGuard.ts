import type { RtcSignalingAuthFailure } from "../rtc/rtcAuthFailure";
import type { AuthMeResponse, AuthUser } from "./authSchemas";

/** 会話画面（`/simple-vrm/` 等）での認証状態に応じた UI / 誘導判定。 */
export type TalkAuthDecision =
    | { action: "none" }
    | { action: "show_header"; user: AuthUser }
    | { action: "authenticated_obs"; user: AuthUser }
    | { action: "redirect_to_auth" }
    | { action: "obs_unauthenticated" };

/** 会話画面の起動前設定ダイアログ表示を制御する認証ゲート状態。 */
export type TalkAuthGateState = "checking" | "ready" | "redirecting";

/** OBS ブラウザーソースが Passkey 認証有効環境で未認証のときに表示する軽量案内。 */
export const OBS_UNAUTHENTICATED_NOTICE =
    "Passkey 認証が有効です。認証済みセッションまたは SINCRO_AUTH_MODE=disabled 構成で利用してください。";

/** 認証確認中または `/auth/` へ遷移中は起動前設定ダイアログの一瞬表示を抑止する。 */
export function shouldRenderStartupDialog(gateState: TalkAuthGateState): boolean {
    return gateState === "ready";
}

/** OBS Studio のブラウザーソース環境かどうかを判定する。 */
export function isObsBrowserEnvironment(targetWindow?: Window): boolean {
    const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
    if (!win) return false;
    return "obsstudio" in win;
}

/**
 * `/api/v1/auth/me` の結果と OBS 環境判定から会話画面の振る舞いを決定する。
 * `disabled` 時は従来構成を保つため一切 UI を出さず、OBS 時は管理導線を重ねない。
 */
export function evaluateTalkAuthState(me: AuthMeResponse, isObs: boolean): TalkAuthDecision {
    if (me.mode === "disabled") {
        return { action: "none" };
    }
    if (me.authenticated && me.user) {
        return isObs
            ? { action: "authenticated_obs", user: me.user }
            : { action: "show_header", user: me.user };
    }
    return isObs ? { action: "obs_unauthenticated" } : { action: "redirect_to_auth" };
}

/**
 * RTC シグナリングの 401/403 失敗時に `/auth/` へ自動誘導すべきかを判定する。
 * 401 未認証は通常ブラウザーで `/auth/` へ誘導し、403 権限不足や OBS 環境は画面内案内へ委ねる。
 */
export function shouldRedirectOnRtcFailure(
    failure: RtcSignalingAuthFailure,
    isObs: boolean,
): boolean {
    return failure.status === 401 && !isObs;
}

/** ロール値を画面表示用の日本語ラベルへ変換する。 */
export function formatAuthRoleLabel(role: AuthUser["role"]): string {
    switch (role) {
        case "admin":
            return "管理者";
        case "member":
            return "メンバー";
        case "guest":
            return "ゲスト";
    }
}

/** ISO8601 UTC 文字列を日本標準時（JST）の人間可読表記へ変換する。 */
export function formatJstDateTime(isoString?: string): string {
    if (!isoString) return "未使用";
    const parsed = new Date(isoString);
    if (Number.isNaN(parsed.getTime())) return isoString;
    return new Intl.DateTimeFormat("ja-JP", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    }).format(parsed);
}
