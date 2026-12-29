import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import type { z } from "zod";
import {
    type AddPasskeyOptionsResponse,
    type AuthMeResponse,
    type AuthSessionResponse,
    type AuthUser,
    addPasskeyOptionsResponseSchema,
    apiErrorBodySchema,
    authMeResponseSchema,
    authSessionResponseSchema,
    authUserUpdateResponseSchema,
    type LoginOptionsResponse,
    loginOptionsResponseSchema,
    type PasskeyRecord,
    passkeyAddResponseSchema,
    passkeyListResponseSchema,
    type RegisterOptionsResponse,
    type RegisterPreviewResponse,
    registerOptionsResponseSchema,
    registerPreviewResponseSchema,
} from "./authSchemas";

const AUTH_API_TIMEOUT_MS = 15_000 as const;

/** 認証・管理 HTTP API の非 2xx 応答を表すエラー。 */
export class AuthApiError extends Error {
    readonly status: number;
    readonly serverMessage?: string;

    constructor(status: number, serverMessage?: string) {
        super(
            serverMessage
                ? `Auth API error (${status}): ${serverMessage}`
                : `Auth API error (${status})`,
        );
        this.name = "AuthApiError";
        this.status = status;
        this.serverMessage = serverMessage;
    }
}

type JsonRequestInit = {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
};

/**
 * 同一オリジン Cookie と CSRF 対策ヘッダー（`Content-Type: application/json`）を付けて JSON 応答を検証する。
 * `sincro-rtc` は状態変更系リクエスト（`DELETE` を含む）すべてに JSON Content-Type を要求するため統一付与する。
 */
export async function requestAuthJson<T>(
    url: string,
    init: JsonRequestInit,
    schema: z.ZodType<T>,
): Promise<T> {
    const response = await executeAuthFetch(url, init);
    const payload: unknown = await response.json();
    return schema.parse(payload);
}

/** 応答本文を持たない状態変更 API（204 No Content 等）を呼び出す。 */
export async function requestAuthNoContent(url: string, init: JsonRequestInit): Promise<void> {
    await executeAuthFetch(url, init);
}

async function executeAuthFetch(url: string, init: JsonRequestInit): Promise<Response> {
    const headers: Record<string, string> = {
        Accept: "application/json",
    };
    let serializedBody: string | undefined;
    if (init.method !== "GET") {
        // CSRF 検証が全状態変更メソッドで application/json を必須とするため、本文なしでも付与する。
        headers["Content-Type"] = "application/json";
        if (init.body !== undefined) {
            serializedBody = JSON.stringify(init.body);
        }
    }
    const signal = init.signal ?? AbortSignal.timeout(AUTH_API_TIMEOUT_MS);
    const response = await fetch(url, {
        method: init.method,
        credentials: "same-origin",
        cache: "no-store",
        headers,
        body: serializedBody,
        signal,
    });
    if (!response.ok) {
        throw new AuthApiError(response.status, await readErrorMessage(response));
    }
    return response;
}

async function readErrorMessage(response: Response): Promise<string | undefined> {
    try {
        const raw: unknown = await response.json();
        const parsed = apiErrorBodySchema.safeParse(raw);
        if (!parsed.success) return undefined;
        return parsed.data.detail ?? parsed.data.error ?? parsed.data.message;
    } catch {
        // JSON 以外のエラー本文（プロキシの HTML 等）はステータスコードのみで扱う。
        return undefined;
    }
}

/** 現在の認証モード・初期化状態・ログイン中ユーザー情報を取得する。 */
export function fetchAuthMe(signal?: AbortSignal): Promise<AuthMeResponse> {
    return requestAuthJson("/api/v1/auth/me", { method: "GET", signal }, authMeResponseSchema);
}

/** 認証済み本人の表示名を更新する。 */
export async function updateMyDisplayName(displayName: string): Promise<AuthUser> {
    const data = await requestAuthJson(
        "/api/v1/auth/me",
        {
            method: "PATCH",
            body: { display_name: displayName },
        },
        authUserUpdateResponseSchema,
    );
    return data.user;
}

/** 招待・初回管理者設定・端末復旧トークンを消費せずに種別・ロール・候補表示名を確認する。 */
export function previewInviteToken(
    token: string,
    signal?: AbortSignal,
): Promise<RegisterPreviewResponse> {
    return requestAuthJson(
        "/api/v1/auth/register/preview",
        {
            method: "POST",
            body: { token },
            signal,
        },
        registerPreviewResponseSchema,
    );
}

/** 初回管理者設定・招待・端末復旧の WebAuthn 登録オプションを取得する。 */
export function fetchRegisterOptions(params: {
    token: string;
    displayName?: string;
}): Promise<RegisterOptionsResponse> {
    return requestAuthJson(
        "/api/v1/auth/register/options",
        {
            method: "POST",
            body: {
                token: params.token,
                display_name: params.displayName ?? "",
            },
        },
        registerOptionsResponseSchema,
    );
}

/** 招待系 Passkey 登録応答を検証し、セッションを確立する。 */
export function verifyRegister(params: {
    challengeId: string;
    label?: string;
    response: RegistrationResponseJSON;
}): Promise<AuthSessionResponse> {
    return requestAuthJson(
        "/api/v1/auth/register/verify",
        {
            method: "POST",
            body: {
                challenge_id: params.challengeId,
                label: params.label ?? "",
                response: params.response,
            },
        },
        authSessionResponseSchema,
    );
}

/** Discoverable Credential による Passkey ログインオプションを取得する。 */
export function fetchLoginOptions(): Promise<LoginOptionsResponse> {
    return requestAuthJson(
        "/api/v1/auth/login/options",
        { method: "POST", body: {} },
        loginOptionsResponseSchema,
    );
}

/** Passkey ログイン応答を検証し、セッション Cookie を発行する。 */
export function verifyLogin(params: {
    challengeId: string;
    response: AuthenticationResponseJSON;
}): Promise<AuthSessionResponse> {
    return requestAuthJson(
        "/api/v1/auth/login/verify",
        {
            method: "POST",
            body: {
                challenge_id: params.challengeId,
                response: params.response,
            },
        },
        authSessionResponseSchema,
    );
}

/** 現在のセッションを失効させてログアウトする。 */
export function logoutSession(): Promise<void> {
    return requestAuthNoContent("/api/v1/auth/logout", { method: "POST", body: {} });
}

/** 自分の全端末のアクティブセッションを一括失効してログアウトする。 */
export function logoutAllSessions(): Promise<void> {
    return requestAuthNoContent("/api/v1/auth/logout-all", { method: "POST", body: {} });
}

/** 自分の登録済み Passkey 一覧を取得する。 */
export async function fetchPasskeys(signal?: AbortSignal): Promise<PasskeyRecord[]> {
    const data = await requestAuthJson(
        "/api/v1/auth/passkeys",
        { method: "GET", signal },
        passkeyListResponseSchema,
    );
    return data.passkeys;
}

/** 自分のアカウントへ追加登録するための Passkey 作成オプションを取得する。 */
export function fetchAddPasskeyOptions(): Promise<AddPasskeyOptionsResponse> {
    return requestAuthJson(
        "/api/v1/auth/passkeys/options",
        { method: "POST", body: {} },
        addPasskeyOptionsResponseSchema,
    );
}

/** 追加作成した Passkey 応答を検証・保存する。 */
export async function verifyAddPasskey(params: {
    challengeId: string;
    label?: string;
    response: RegistrationResponseJSON;
}): Promise<PasskeyRecord> {
    const data = await requestAuthJson(
        "/api/v1/auth/passkeys",
        {
            method: "POST",
            body: {
                challenge_id: params.challengeId,
                label: params.label ?? "",
                response: params.response,
            },
        },
        passkeyAddResponseSchema,
    );
    return data.passkey;
}

/** 指定した自分の Passkey を削除する。最後の 1 件の場合は HTTP 409 が返る。 */
export function deletePasskey(credentialId: string): Promise<void> {
    return requestAuthNoContent(`/api/v1/auth/passkeys/${encodeURIComponent(credentialId)}`, {
        method: "DELETE",
    });
}
