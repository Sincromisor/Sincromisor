import { type FormEvent, useId, useState } from "react";
import type { AuthFragmentToken } from "../../features/auth/authFragment";
import type { AuthUser, InviteKind } from "../../features/auth/authSchemas";
import {
    formatAuthErrorMessage,
    runInvitePasskeyRegistration,
} from "../../features/auth/passkeyCeremony";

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
 * URL フラグメントは上位で既に履歴から除去済みであり、手動貼り付け経路でも同じ登録 API を呼ぶ。
 */
export function InviteRegisterSection({
    initialFragment,
    initialized,
    passkeySupported,
    onRegistered,
}: InviteRegisterSectionProps) {
    const [token, setToken] = useState(initialFragment?.token ?? "");
    const [displayName, setDisplayName] = useState("");
    const [label, setLabel] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

    const tokenInputId = useId();
    const displayNameInputId = useId();
    const labelInputId = useId();

    const kind = initialFragment?.kind ?? (initialized ? "invite" : "bootstrap");
    const isRecovery = kind === "recovery";
    const { title, submitLabel } = describeTokenKind(kind);

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmedToken = token.trim();
        if (trimmedToken === "") {
            setErrorMessage("招待・セットアップトークンを入力してください。");
            return;
        }
        if (!isRecovery && displayName.trim() === "") {
            setErrorMessage("表示名を入力してください。");
            return;
        }
        setSubmitting(true);
        setErrorMessage(undefined);
        void runInvitePasskeyRegistration({
            token: trimmedToken,
            displayName: isRecovery ? undefined : displayName.trim(),
            label: label.trim() || undefined,
        })
            .then((result) => {
                setToken("");
                onRegistered(result.user);
            })
            .catch((error: unknown) => {
                setErrorMessage(formatAuthErrorMessage(error));
            })
            .finally(() => {
                setSubmitting(false);
            });
    };

    return (
        <section className="sincroPortalCard" aria-labelledby="register-section-heading">
            <h2 id="register-section-heading">{title}</h2>
            {initialFragment && (
                <div className="sincroPortalBanner sincroPortalBanner--info" role="status">
                    リンクからトークンを読み込み、URL 履歴から自動的に消去しました。
                </div>
            )}
            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {errorMessage}
                </div>
            )}
            <form className="sincroPortalForm" onSubmit={handleSubmit}>
                {!initialFragment && (
                    <div className="sincroPortalField">
                        <label htmlFor={tokenInputId}>招待・セットアップ・復旧トークン</label>
                        <input
                            id={tokenInputId}
                            type="text"
                            className="sincroPortalInput sincroPortalCode"
                            value={token}
                            onChange={(event) => setToken(event.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                            required
                        />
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
                            required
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
                        disabled={!passkeySupported || submitting}
                    >
                        {submitting ? "Passkey を登録しています..." : submitLabel}
                    </button>
                </div>
            </form>
        </section>
    );
}
