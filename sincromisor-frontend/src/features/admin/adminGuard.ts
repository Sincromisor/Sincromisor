import { AuthApiError } from "../auth/authApiClient";
import type { AuthMeResponse, AuthUser, InviteKind } from "../auth/authSchemas";
import { formatAuthErrorMessage } from "../auth/passkeyCeremony";
import type { FamilyMemoryKind } from "./adminSchemas";

/** `/admin/` ページのアクセス制御判定結果。 */
export type AdminAccessDecision =
    | { state: "disabled" }
    | { state: "redirect_to_auth" }
    | { state: "forbidden"; user: AuthUser }
    | { state: "allowed"; user: AuthUser };

/**
 * `GET /api/v1/auth/me` の応答から `/admin/` の表示状態を判定する。
 * `disabled` は機能無効画面、未認証は `/auth/` 誘導、非 `admin` はアクセス不可画面とする。
 */
export function evaluateAdminAccess(me: AuthMeResponse): AdminAccessDecision {
    if (me.mode === "disabled") {
        return { state: "disabled" };
    }
    if (!me.authenticated || !me.user) {
        return { state: "redirect_to_auth" };
    }
    if (me.user.role !== "admin") {
        return { state: "forbidden", user: me.user };
    }
    return { state: "allowed", user: me.user };
}

/** 家族記憶の種別を表示用の日本語ラベルへ変換する。 */
export function formatFamilyMemoryKindLabel(kind: FamilyMemoryKind): string {
    switch (kind) {
        case "shared":
            return "共有記憶";
        case "member":
            return "メンバー記憶";
        case "episode":
            return "エピソード";
        case "self_note":
            return "自己成長メモ";
    }
}

/** 家族記憶のカテゴリ値を日本語表示ラベルへ変換する。未知の自由文字列はそのまま返す。 */
export function formatFamilyMemoryCategoryLabel(category: string): string {
    switch (category) {
        case "fact":
            return "事実（fact）";
        case "event":
            return "出来事（event）";
        case "rule":
            return "約束・ルール（rule）";
        case "topic":
            return "話題（topic）";
        case "preference":
            return "好み（preference）";
        case "profile":
            return "プロフィール（profile）";
        default:
            return category;
    }
}

/** 招待種別を表示用の日本語ラベルへ変換する。 */
export function formatInviteKindLabel(kind: InviteKind): string {
    switch (kind) {
        case "bootstrap":
            return "初回設定";
        case "invite":
            return "家族招待";
        case "recovery":
            return "端末復旧";
    }
}

/** サーバーが返した相対パス（`/auth/#invite=...` 等）をコピー用の完全 URL へ変換する。 */
export function buildAbsoluteInviteUrl(origin: string, relativePath: string): string {
    const normalizedOrigin = origin.endsWith("/") ? origin.slice(0, -1) : origin;
    const normalizedPath = relativePath.startsWith("/") ? relativePath : `/${relativePath}`;
    return `${normalizedOrigin}${normalizedPath}`;
}

/** API 失敗が HTTP 401（セッション失効）または HTTP 403（権限不足）であれば対応ハンドラを実行して true を返す。 */
export function handleAdminAuthFailure(
    error: unknown,
    handlers: { onUnauthorized: () => void; onForbidden: () => void },
): boolean {
    if (!(error instanceof AuthApiError)) return false;
    if (error.status === 401) {
        handlers.onUnauthorized();
        return true;
    }
    if (error.status === 403) {
        handlers.onForbidden();
        return true;
    }
    return false;
}

/** 管理者画面・家族記憶プロキシの API エラーを日本語案内文へ変換する。 */
export function formatAdminErrorMessage(error: unknown): string {
    if (error instanceof AuthApiError) {
        if (error.status === 502 || error.status === 503) {
            return "家族記憶サービス（AgentServer）へ接続できません。サービスの起動状態と設定を確認してください。";
        }
        if (error.status === 404) {
            return "対象のデータが見つかりませんでした。すでに削除された可能性があります。";
        }
    }
    return formatAuthErrorMessage(error);
}
