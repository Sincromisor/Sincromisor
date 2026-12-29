import {
    type AuthenticationResponseJSON,
    browserSupportsWebAuthn,
    type RegistrationResponseJSON,
    sendSignal,
    startAuthentication,
    startRegistration,
    WebAuthnError,
} from "@simplewebauthn/browser";
import { frontendLogger } from "../../shared/logging/appLogger";
import {
    AuthApiError,
    fetchAddPasskeyOptions,
    fetchLoginOptions,
    fetchRegisterOptions,
    verifyAddPasskey,
    verifyLogin,
    verifyRegister,
} from "./authApiClient";
import type { AuthSessionResponse, PasskeyRecord } from "./authSchemas";

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 現在のブラウザーが WebAuthn / Passkey API をサポートしているか返す。 */
export function isPasskeySupportedInBrowser(): boolean {
    return browserSupportsWebAuthn();
}

/**
 * 招待・初回管理者設定・端末復旧トークンを使って Passkey を新規登録し、セッションを確立する。
 * WebAuthn 端末対話とサーバー検証の例外経路を分離し、検証失敗時のみ Signal API で孤立鍵を通知する。
 */
export async function runInvitePasskeyRegistration(params: {
    token: string;
    displayName?: string;
    label?: string;
}): Promise<AuthSessionResponse> {
    const options = await fetchRegisterOptions({
        token: params.token,
        displayName: params.displayName,
    });
    const response = await executeRegistrationCeremony(options.public_key);
    try {
        return await verifyRegister({
            challengeId: options.challenge_id,
            label: params.label,
            response,
        });
    } catch (error) {
        await notifyUnknownCredentialSafely(options.public_key.rp.id, response.id);
        throw error;
    }
}

/**
 * Discoverable Credential を用いて Passkey でサインインする。
 * サーバー側が未登録鍵として HTTP 404 を返した場合は Signal API で認証器へ通知する。
 */
export async function runPasskeyLogin(): Promise<AuthSessionResponse> {
    const options = await fetchLoginOptions();
    const response = await executeAuthenticationCeremony(options.public_key);
    try {
        return await verifyLogin({
            challengeId: options.challenge_id,
            response,
        });
    } catch (error) {
        if (error instanceof AuthApiError && error.status === 404) {
            await notifyUnknownCredentialSafely(options.public_key.rpId, response.id);
        }
        throw error;
    }
}

/** ログイン済みアカウントへ新しい Passkey を追加登録する。 */
export async function runAddPasskey(label?: string): Promise<PasskeyRecord> {
    const options = await fetchAddPasskeyOptions();
    const response = await executeRegistrationCeremony(options.public_key);
    try {
        return await verifyAddPasskey({
            challengeId: options.challenge_id,
            label,
            response,
        });
    } catch (error) {
        await notifyUnknownCredentialSafely(options.public_key.rp.id, response.id);
        throw error;
    }
}

async function executeRegistrationCeremony(
    optionsJSON: Parameters<typeof startRegistration>[0]["optionsJSON"],
): Promise<RegistrationResponseJSON> {
    return startRegistration({ optionsJSON });
}

async function executeAuthenticationCeremony(
    optionsJSON: Parameters<typeof startAuthentication>[0]["optionsJSON"],
): Promise<AuthenticationResponseJSON> {
    return startAuthentication({ optionsJSON });
}

/**
 * サーバー由来の RP ID と未パディング Base64URL 鍵 ID を検証した上で Signal API を補助実行する。
 * `window.location.hostname` は親ドメイン構成と食い違うため参照しない。
 */
async function notifyUnknownCredentialSafely(
    rpId: string | undefined,
    credentialId: string,
): Promise<void> {
    if (!rpId || !isUnpaddedBase64Url(credentialId)) return;
    try {
        await sendSignal({
            signalName: "unknownCredential",
            rpID: rpId,
            credentialID: credentialId,
        });
    } catch (error) {
        // バックグラウンド同期の失敗は UX を妨げないため警告に留める。
        frontendLogger.warn("WebAuthn unknownCredential signal failed.", { error });
    }
}

function isUnpaddedBase64Url(value: string): boolean {
    return value.length > 0 && value.length % 4 !== 1 && BASE64URL_PATTERN.test(value);
}

/** 認証・Passkey 操作で発生した例外を利用者向けの日本語案内文へ変換する。 */
export function formatAuthErrorMessage(error: unknown): string {
    if (error instanceof WebAuthnError) {
        return formatWebAuthnErrorName(error.name);
    }
    if (error instanceof DOMException) {
        return formatWebAuthnErrorName(error.name);
    }
    if (error instanceof AuthApiError) {
        return formatAuthApiErrorMessage(error);
    }
    return "処理中に通信エラーが発生しました。接続状態を確認して再度お試しください。";
}

function formatWebAuthnErrorName(name: string): string {
    switch (name) {
        case "NotAllowedError":
            return "Passkey の操作がキャンセルされたか、時間切れになりました。もう一度お試しください。";
        case "InvalidStateError":
            return "この端末の Passkey はすでにアカウントへ登録されています。";
        case "SecurityError":
            return "接続先オリジンまたは RP ID の設定が一致しないため、Passkey を利用できません。HTTPS または localhost でアクセスしてください。";
        case "AbortError":
            return "Passkey の操作が中断されました。";
        default:
            return "お使いのブラウザーまたは端末で Passkey を完了できませんでした。";
    }
}

function formatAuthApiErrorMessage(error: AuthApiError): string {
    const serverMessage = error.serverMessage ?? "";
    if (error.status === 409) {
        if (serverMessage.includes("last passkey")) {
            return "最後の Passkey は削除できません。別の Passkey を追加してから削除してください。";
        }
        if (serverMessage.includes("last active administrator")) {
            return "最後の有効な管理者は変更・無効化できません。先に別の管理者を設定してください。";
        }
        if (serverMessage.includes("Bootstrap")) {
            return "初回管理者セットアップはすでに完了しています。Passkey でサインインしてください。";
        }
        return "現在の状態と競合したため変更できませんでした。画面を再読み込みして状態を確認してください。";
    }
    if (error.status === 400) {
        if (serverMessage.includes("Invite token")) {
            return "招待・復旧トークンが無効または期限切れです。管理者に新しいリンクの発行を依頼してください。";
        }
        return "入力内容またはトークンを確認して、もう一度お試しください。";
    }
    if (error.status === 401) {
        return "認証に失敗したか、セッションの有効期限が切れました。再度サインインしてください。";
    }
    if (error.status === 403) {
        return "この操作を実行する権限がありません。";
    }
    if (error.status === 429) {
        return "認証の試行が集中しています。少し時間を置いてから再度お試しください。";
    }
    return `サーバー処理に失敗しました（HTTP ${error.status}）。時間をおいて再度お試しください。`;
}
