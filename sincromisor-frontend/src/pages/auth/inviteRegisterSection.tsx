import { type FormEvent, useCallback, useId, useState } from "react";
import type { AuthFragmentToken } from "../../features/auth/authFragment";
import type {
    AuthUser,
    InviteKind,
    RegisterPreviewResponse,
} from "../../features/auth/authSchemas";
import {
    formatAuthErrorMessage,
    runInvitePasskeyRegistration,
} from "../../features/auth/passkeyCeremony";
import { formatAuthRoleLabel } from "../../features/auth/talkAuthGuard";
import { useInvitePreview } from "./useInvitePreview";

type InviteRegisterSectionProps = {
    initialFragment?: AuthFragmentToken;
    initialized: boolean;
    passkeySupported: boolean;
    onRegistered: (user: AuthUser) => void;
};

function describeTokenKind(kind?: InviteKind): { title: string; submitLabel: string } {
    switch (kind) {
        case "bootstrap":
            return {
                title: "初回管理者の Passkey を登録",
                submitLabel: "管理者の Passkey を登録する",
            };
        case "recovery":
            return {
                title: "端末復旧用の Passkey を登録",
                submitLabel: "復旧用 Passkey を登録する",
            };
        default:
            return {
                title: "招待リンクから Passkey を登録",
                submitLabel: "Passkey を登録してサインイン",
            };
    }
}

/**
 * `#bootstrap=` / `#invite=` / `#recovery=` トークンを消費して Passkey 登録を行うセクション。
 *
 * `useInvitePreview` でトークンを消費せずに種別・ロール・候補表示名を確認し、
 * フラグメント由来のトークンが無効・期限切れの場合は手動入力へ切り替えられる導線を出す。
 */
export function InviteRegisterSection({
    initialFragment,
    initialized,
    passkeySupported,
    onRegistered,
}: InviteRegisterSectionProps) {
    const [token, setToken] = useState(initialFragment?.token ?? "");
    const [manualOverride, setManualOverride] = useState(false);
    const [displayName, setDisplayName] = useState("");
    const [label, setLabel] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | undefined>(undefined);

    const tokenInputId = useId();
    const displayNameInputId = useId();
    const labelInputId = useId();

    const handlePreviewResolved = useCallback((info: RegisterPreviewResponse) => {
        if (info.kind !== "recovery" && info.display_name_hint !== "") {
            setDisplayName((current) => (current.trim() === "" ? info.display_name_hint : current));
        }
    }, []);

    const {
        preview,
        previewToken,
        previewing,
        previewError,
        requestPreview,
        ensurePreview,
        resetPreview,
        clearPreviewError,
    } = useInvitePreview(initialFragment?.token, handlePreviewResolved);

    const useFragmentMode = Boolean(initialFragment) && !manualOverride;
    const errorMessage = submitError ?? previewError;
    const effectiveKind =
        preview?.kind ??
        (useFragmentMode ? initialFragment?.kind : undefined) ??
        (initialized ? "invite" : "bootstrap");
    const isRecovery = effectiveKind === "recovery";
    const fragmentPreviewFailed =
        useFragmentMode && !previewing && preview === undefined && previewError !== undefined;
    const { title, submitLabel } = describeTokenKind(effectiveKind);

    const handleCheckToken = () => {
        const trimmedToken = token.trim();
        if (trimmedToken === "") {
            setSubmitError("招待・セットアップ・復旧トークンを入力してください。");
            return;
        }
        setSubmitError(undefined);
        requestPreview(trimmedToken);
    };

    const handleSwitchToManualInput = () => {
        setManualOverride(true);
        setToken("");
        setSubmitError(undefined);
        resetPreview();
    };

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmedToken = token.trim();
        if (trimmedToken === "") {
            setSubmitError("招待・セットアップトークンを入力してください。");
            return;
        }
        setSubmitting(true);
        setSubmitError(undefined);
        clearPreviewError();
        try {
            const activePreview = await ensurePreview(trimmedToken);
            const resolvedRecovery = activePreview.kind === "recovery";
            const resolvedName =
                displayName.trim() || (!resolvedRecovery ? activePreview.display_name_hint : "");
            if (!resolvedRecovery && resolvedName === "") {
                setSubmitError("表示名を入力してください。");
                return;
            }
            const result = await runInvitePasskeyRegistration({
                token: trimmedToken,
                displayName: resolvedRecovery ? undefined : resolvedName,
                label: label.trim() || undefined,
            });
            setToken("");
            resetPreview();
            onRegistered(result.user);
        } catch (error: unknown) {
            setSubmitError(formatAuthErrorMessage(error));
        } finally {
            setSubmitting(false);
        }
    };

    const formBody = (
        <>
            {useFragmentMode && !fragmentPreviewFailed && (
                <div className="sincroPortalBanner sincroPortalBanner--info" role="status">
                    リンクからトークンを読み込み、URL 履歴から自動的に消去しました。
                </div>
            )}
            {preview && <InvitePreviewBanner preview={preview} />}
            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    <div>{errorMessage}</div>
                    {fragmentPreviewFailed && (
                        <div className="sincroPortalActions" style={{ marginTop: "10px" }}>
                            <button
                                type="button"
                                className="sincroPortalButton sincroPortalButton--secondary"
                                onClick={handleSwitchToManualInput}
                            >
                                別のトークンを手動で入力する
                            </button>
                        </div>
                    )}
                </div>
            )}
            <form className="sincroPortalForm" onSubmit={(event) => void handleSubmit(event)}>
                {!useFragmentMode && (
                    <div className="sincroPortalField">
                        <label htmlFor={tokenInputId}>招待・セットアップ・復旧トークン</label>
                        <input
                            id={tokenInputId}
                            type="text"
                            className="sincroPortalInput sincroPortalCode"
                            value={token}
                            onChange={(event) => {
                                const next = event.target.value;
                                setToken(next);
                                setSubmitError(undefined);
                                if (previewToken !== next.trim()) {
                                    resetPreview();
                                }
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            required
                        />
                        <div className="sincroPortalActions">
                            <button
                                type="button"
                                className="sincroPortalButton sincroPortalButton--secondary"
                                onClick={handleCheckToken}
                                disabled={previewing || submitting}
                            >
                                {previewing ? "トークンを確認しています..." : "トークンを確認"}
                            </button>
                        </div>
                    </div>
                )}
                {!isRecovery && (
                    <div className="sincroPortalField">
                        <label htmlFor={displayNameInputId}>表示名</label>
                        <input
                            id={displayNameInputId}
                            type="text"
                            className="sincroPortalInput"
                            value={displayName}
                            onChange={(event) => setDisplayName(event.target.value)}
                            maxLength={64}
                            autoComplete="name"
                            required={useFragmentMode || preview !== undefined}
                        />
                    </div>
                )}
                <div className="sincroPortalField">
                    <label htmlFor={labelInputId}>Passkey のラベル（任意）</label>
                    <input
                        id={labelInputId}
                        type="text"
                        className="sincroPortalInput"
                        value={label}
                        onChange={(event) => setLabel(event.target.value)}
                        maxLength={64}
                        placeholder="例: 自宅PC / スマートフォン"
                    />
                </div>
                <div className="sincroPortalActions">
                    <button
                        type="submit"
                        className="sincroPortalButton"
                        disabled={
                            !passkeySupported || submitting || previewing || fragmentPreviewFailed
                        }
                    >
                        {submitting ? "Passkey を登録しています..." : submitLabel}
                    </button>
                </div>
            </form>
        </>
    );

    if (initialized && !initialFragment) {
        return (
            <details className="sincroPortalDetails">
                <summary>招待・復旧トークンで新しい Passkey を登録する</summary>
                <h2 id="register-section-heading" style={{ marginTop: 0 }}>
                    {title}
                </h2>
                {formBody}
            </details>
        );
    }

    return (
        <section className="sincroPortalCard" aria-labelledby="register-section-heading">
            <h2 id="register-section-heading">{title}</h2>
            {formBody}
        </section>
    );
}

function InvitePreviewBanner({ preview }: { preview: RegisterPreviewResponse }) {
    return (
        <div className="sincroPortalBanner sincroPortalBanner--info" role="status">
            {preview.kind === "recovery" ? (
                <>
                    対象アカウント: <strong>{preview.display_name_hint}</strong>（
                    {formatAuthRoleLabel(preview.role)}
                    ）の端末復旧トークンです。表示名の入力は不要です。
                </>
            ) : (
                <>
                    付与ロール:{" "}
                    <span className="sincroPortalBadge">{formatAuthRoleLabel(preview.role)}</span>
                    {preview.display_name_hint && <>（表示名候補: {preview.display_name_hint}）</>}
                </>
            )}
        </div>
    );
}
