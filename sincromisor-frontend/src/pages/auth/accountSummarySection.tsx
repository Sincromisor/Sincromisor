import { type FormEvent, useEffect, useId, useState } from "react";
import {
    AuthApiError,
    logoutAllSessions,
    logoutSession,
    updateMyDisplayName,
} from "../../features/auth/authApiClient";
import { formatNextPathLabel } from "../../features/auth/authFragment";
import type { AuthUser } from "../../features/auth/authSchemas";
import { formatAuthErrorMessage } from "../../features/auth/passkeyCeremony";
import { ConfirmActionDialog } from "../../features/auth/react/confirmActionDialog";
import { formatAuthRoleLabel } from "../../features/auth/talkAuthGuard";

type AccountSummarySectionProps = {
    user: AuthUser;
    nextPath: string;
    onUserUpdated: (user: AuthUser) => void;
    onLoggedOut: (reason?: string) => void;
};

/**
 * サインイン中アカウントの概要・自分の表示名更新・戻り先リンク・ログアウト操作を担うカード。
 * 戻り先パスに応じた文言へ切り替え、`/admin/` 戻り時の重複リンクを避ける。
 */
export function AccountSummarySection({
    user,
    nextPath,
    onUserUpdated,
    onLoggedOut,
}: AccountSummarySectionProps) {
    const [displayName, setDisplayName] = useState(user.display_name);
    const [savingName, setSavingName] = useState(false);
    const [nameFeedback, setNameFeedback] = useState<string | undefined>(undefined);
    const [actionError, setActionError] = useState<string | undefined>(undefined);
    const [loggingOut, setLoggingOut] = useState(false);
    const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
    const [loggingOutAll, setLoggingOutAll] = useState(false);
    const displayNameInputId = useId();

    const handleActionError = (error: unknown) => {
        if (error instanceof AuthApiError && error.status === 401) {
            onLoggedOut("セッションの有効期限が切れました。再度サインインしてください。");
            return;
        }
        setActionError(formatAuthErrorMessage(error));
    };

    useEffect(() => {
        setDisplayName(user.display_name);
    }, [user.display_name]);

    const handleSaveDisplayName = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmed = displayName.trim();
        if (trimmed === "" || trimmed === user.display_name) return;
        setSavingName(true);
        setNameFeedback(undefined);
        setActionError(undefined);
        void updateMyDisplayName(trimmed)
            .then((updated) => {
                onUserUpdated(updated);
                setNameFeedback("表示名を更新しました。");
            })
            .catch(handleActionError)
            .finally(() => {
                setSavingName(false);
            });
    };

    const handleLogout = () => {
        setLoggingOut(true);
        setActionError(undefined);
        void logoutSession()
            .then(() => {
                onLoggedOut();
            })
            .catch(handleActionError)
            .finally(() => {
                setLoggingOut(false);
            });
    };

    const handleConfirmLogoutAll = () => {
        setLoggingOutAll(true);
        setActionError(undefined);
        void logoutAllSessions()
            .then(() => {
                onLoggedOut("すべての端末からログアウトしました。");
            })
            .catch(handleActionError)
            .finally(() => {
                setLoggingOutAll(false);
                setConfirmLogoutAll(false);
            });
    };

    const nextIsAdmin = nextPath.startsWith("/admin");

    return (
        <section className="sincroPortalCard" aria-labelledby="account-summary-heading">
            <h2 id="account-summary-heading">サインイン中のアカウント</h2>
            <div className="sincroPortalActions" style={{ marginBottom: "14px" }}>
                <strong>{user.display_name}</strong>
                <span className="sincroPortalBadge">{formatAuthRoleLabel(user.role)}</span>
            </div>
            {nameFeedback && (
                <div className="sincroPortalBanner sincroPortalBanner--ok" role="status">
                    {nameFeedback}
                </div>
            )}
            {actionError && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {actionError}
                </div>
            )}
            <form
                className="sincroPortalForm"
                onSubmit={handleSaveDisplayName}
                style={{ marginBottom: "16px" }}
            >
                <div className="sincroPortalField">
                    <label htmlFor={displayNameInputId}>表示名</label>
                    <input
                        id={displayNameInputId}
                        type="text"
                        className="sincroPortalInput"
                        value={displayName}
                        onChange={(event) => setDisplayName(event.target.value)}
                        maxLength={64}
                        required
                    />
                </div>
                <div className="sincroPortalActions">
                    <button
                        type="submit"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        disabled={
                            savingName ||
                            displayName.trim() === "" ||
                            displayName.trim() === user.display_name
                        }
                    >
                        {savingName ? "更新中..." : "表示名を変更"}
                    </button>
                </div>
            </form>
            <div className="sincroPortalActions">
                <a className="sincroPortalButton" href={nextPath}>
                    {formatNextPathLabel(nextPath)}
                </a>
                {user.role === "admin" && !nextIsAdmin && (
                    <a className="sincroPortalButton sincroPortalButton--secondary" href="/admin/">
                        管理者コンソールを開く
                    </a>
                )}
                <button
                    type="button"
                    className="sincroPortalButton sincroPortalButton--secondary"
                    onClick={handleLogout}
                    disabled={loggingOut || loggingOutAll}
                >
                    {loggingOut ? "ログアウト中..." : "ログアウト"}
                </button>
                <button
                    type="button"
                    className="sincroPortalButton sincroPortalButton--danger"
                    onClick={() => setConfirmLogoutAll(true)}
                    disabled={loggingOut || loggingOutAll}
                >
                    すべての端末からログアウト
                </button>
            </div>

            <ConfirmActionDialog
                open={confirmLogoutAll}
                title="すべての端末からログアウトしますか？"
                description="現在利用中のこのブラウザーを含む、すべての端末のログインセッションを直ちに失効させます。"
                confirmLabel="すべてログアウト"
                pending={loggingOutAll}
                onConfirm={handleConfirmLogoutAll}
                onCancel={() => setConfirmLogoutAll(false)}
            />
        </section>
    );
}
