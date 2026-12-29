import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { previewInviteToken } from "../../features/auth/authApiClient";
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
 * `POST /api/v1/auth/register/preview` でトークンを消費せずに種別・ロール・候補表示名を確認し、
 * 手動貼り付け時でも復旧トークンの表示名入力不要化と招待時の候補名プリフィルを行う。
 * 初期化済みかつフラグメント未指定時は既存利用者の誤入力を防ぐため既定で折りたたむ。
 */
export function InviteRegisterSection({
    initialFragment,
    initialized,
    passkeySupported,
    onRegistered,
}: InviteRegisterSectionProps) {
    const [token, setToken] = useState(initialFragment?.token ?? "");
    const [preview, setPreview] = useState<RegisterPreviewResponse | undefined>(undefined);
    const [previewToken, setPreviewToken] = useState<string | undefined>(undefined);
    const [previewing, setPreviewing] = useState(false);
    const [displayName, setDisplayName] = useState("");
    const [label, setLabel] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

    const tokenInputId = useId();
    const displayNameInputId = useId();
    const labelInputId = useId();

    const applyPreviewResult = useCallback(
        (trimmedToken: string, info: RegisterPreviewResponse) => {
            setPreview(info);
            setPreviewToken(trimmedToken);
            if (info.kind !== "recovery" && info.display_name_hint !== "") {
                setDisplayName((current) =>
                    current.trim() === "" ? info.display_name_hint : current,
                );
            }
        },
        [],
    );

    useEffect(() => {
        const fragToken = initialFragment?.token.trim();
        if (!fragToken) return;
        const controller = new AbortController();
        setPreviewing(true);
        setErrorMessage(undefined);
        void previewInviteToken(fragToken, controller.signal)
            .then((info) => {
                applyPreviewResult(fragToken, info);
            })
            .catch((error: unknown) => {
                if (controller.signal.aborted) return;
                setErrorMessage(formatAuthErrorMessage(error));
            })
            .finally(() => {
                if (!controller.signal.aborted) {
                    setPreviewing(false);
                }
            });
        return () => controller.abort();
    }, [applyPreviewResult, initialFragment?.token]);

    const effectiveKind =
        preview?.kind ?? initialFragment?.kind ?? (initialized ? "invite" : "bootstrap");
    const isRecovery = effectiveKind === "recovery";
    const { title, submitLabel } = describeTokenKind(effectiveKind);

    const handleCheckToken = () => {
        const trimmedToken = token.trim();
        if (trimmedToken === "") {
            setErrorMessage("招待・セットアップ・復旧トークンを入力してください。");
            return;
        }
        setPreviewing(true);
        setErrorMessage(undefined);
        void previewInviteToken(trimmedToken)
            .then((info) => {
                applyPreviewResult(trimmedToken, info);
            })
            .catch((error: unknown) => {
                setPreview(undefined);
                setPreviewToken(undefined);
                setErrorMessage(formatAuthErrorMessage(error));
            })
            .finally(() => {
                setPreviewing(false);
            });
    };

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmedToken = token.trim();
        if (trimmedToken === "") {
            setErrorMessage("招待・セットアップトークンを入力してください。");
            return;
        }
        setSubmitting(true);
        setErrorMessage(undefined);
        try {
            let activePreview = previewToken === trimmedToken ? preview : undefined;
            if (!activePreview) {
                activePreview = await previewInviteToken(trimmedToken);
                applyPreviewResult(trimmedToken, activePreview);
            }
            const resolvedRecovery = activePreview.kind === "recovery";
            const resolvedName =
                displayName.trim() || (!resolvedRecovery ? activePreview.display_name_hint : "");
            if (!resolvedRecovery && resolvedName === "") {
                setErrorMessage("表示名を入力してください。");
                return;
            }
            const result = await runInvitePasskeyRegistration({
                token: trimmedToken,
                displayName: resolvedRecovery ? undefined : resolvedName,
                label: label.trim() || undefined,
            });
            setToken("");
            setPreview(undefined);
            setPreviewToken(undefined);
            onRegistered(result.user);
        } catch (error: unknown) {
            setErrorMessage(formatAuthErrorMessage(error));
        } finally {
            setSubmitting(false);
        }
    };

    const formBody = (
        <>
            {initialFragment && (
                <div className="sincroPortalBanner sincroPortalBanner--info" role="status">
                    リンクからトークンを読み込み、URL 履歴から自動的に消去しました。
                </div>
            )}
            {preview && (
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
                            <span className="sincroPortalBadge">
                                {formatAuthRoleLabel(preview.role)}
                            </span>
                            {preview.display_name_hint && (
                                <>（表示名候補: {preview.display_name_hint}）</>
                            )}
                        </>
                    )}
                </div>
            )}
            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {errorMessage}
                </div>
            )}
            <form className="sincroPortalForm" onSubmit={(event) => void handleSubmit(event)}>
                {!initialFragment && (
                    <div className="sincroPortalField">
                        <label htmlFor={tokenInputId}>招待・セットアップ・復旧トークン</label>
                        <input
                            id={tokenInputId}
                            type="text"
                            className="sincroPortalInput sincroPortalCode"
                            value={token}
                            onChange={(event) => {
                                setToken(event.target.value);
                                if (previewToken !== event.target.value.trim()) {
                                    setPreview(undefined);
                                    setPreviewToken(undefined);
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
                            required={Boolean(initialFragment) || preview !== undefined}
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
                        disabled={!passkeySupported || submitting || previewing}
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
