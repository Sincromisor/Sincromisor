import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import {
    AuthApiError,
    deletePasskey,
    fetchPasskeys,
    logoutSession,
} from "../../features/auth/authApiClient";
import type { AuthUser, PasskeyRecord } from "../../features/auth/authSchemas";
import { formatAuthErrorMessage, runAddPasskey } from "../../features/auth/passkeyCeremony";
import { ConfirmActionDialog } from "../../features/auth/react/confirmActionDialog";
import { formatAuthRoleLabel, formatJstDateTime } from "../../features/auth/talkAuthGuard";

type PasskeyListSectionProps = {
    user: AuthUser;
    nextPath: string;
    passkeySupported: boolean;
    onLoggedOut: (reason?: string) => void;
};

/**
 * ログイン済みユーザー向けのアカウント概要・Passkey 管理・ログアウト操作セクション。
 * 最後の 1 件削除はサーバーから HTTP 409 で拒否され、追加を促す日本語エラーを案内する。
 */
export function PasskeyListSection({
    user,
    nextPath,
    passkeySupported,
    onLoggedOut,
}: PasskeyListSectionProps) {
    const [passkeys, setPasskeys] = useState<PasskeyRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [newLabel, setNewLabel] = useState("");
    const [adding, setAdding] = useState(false);
    const [loggingOut, setLoggingOut] = useState(false);
    const [deletingTarget, setDeletingTarget] = useState<PasskeyRecord | undefined>(undefined);
    const [deletingBusy, setDeletingBusy] = useState(false);
    const [statusMessage, setStatusMessage] = useState<string | undefined>(undefined);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
    const addLabelInputId = useId();

    const handleSessionOrError = useCallback(
        (error: unknown) => {
            if (error instanceof AuthApiError && error.status === 401) {
                onLoggedOut("セッションの有効期限が切れました。再度サインインしてください。");
                return;
            }
            setErrorMessage(formatAuthErrorMessage(error));
        },
        [onLoggedOut],
    );

    const loadPasskeys = useCallback(
        async (signal?: AbortSignal) => {
            setLoading(true);
            try {
                const list = await fetchPasskeys(signal);
                setPasskeys(list);
            } catch (error: unknown) {
                if (signal?.aborted) return;
                handleSessionOrError(error);
            } finally {
                if (!signal?.aborted) {
                    setLoading(false);
                }
            }
        },
        [handleSessionOrError],
    );

    useEffect(() => {
        const controller = new AbortController();
        void loadPasskeys(controller.signal);
        return () => controller.abort();
    }, [loadPasskeys]);

    const handleAddPasskey = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setAdding(true);
        setErrorMessage(undefined);
        setStatusMessage(undefined);
        void runAddPasskey(newLabel.trim() || undefined)
            .then((created) => {
                setPasskeys((current) => [created, ...current]);
                setNewLabel("");
                setStatusMessage("新しい Passkey を追加しました。");
            })
            .catch(handleSessionOrError)
            .finally(() => {
                setAdding(false);
            });
    };

    const handleConfirmDelete = () => {
        if (!deletingTarget) return;
        const targetId = deletingTarget.credential_id;
        setDeletingBusy(true);
        setErrorMessage(undefined);
        setStatusMessage(undefined);
        void deletePasskey(targetId)
            .then(() => {
                setPasskeys((current) => current.filter((item) => item.credential_id !== targetId));
                setStatusMessage("Passkey を削除しました。");
            })
            .catch(handleSessionOrError)
            .finally(() => {
                setDeletingBusy(false);
                setDeletingTarget(undefined);
            });
    };

    const handleLogout = () => {
        setLoggingOut(true);
        setErrorMessage(undefined);
        void logoutSession()
            .then(() => {
                onLoggedOut();
            })
            .catch(handleSessionOrError)
            .finally(() => {
                setLoggingOut(false);
            });
    };

    return (
        <div className="sincroPortalStack">
            <section className="sincroPortalCard" aria-labelledby="account-summary-heading">
                <h2 id="account-summary-heading">サインイン中のアカウント</h2>
                <div className="sincroPortalActions" style={{ marginBottom: "14px" }}>
                    <strong>{user.display_name}</strong>
                    <span className="sincroPortalBadge">{formatAuthRoleLabel(user.role)}</span>
                </div>
                <div className="sincroPortalActions">
                    <a className="sincroPortalButton" href={nextPath}>
                        会話画面へ進む
                    </a>
                    {user.role === "admin" && (
                        <a
                            className="sincroPortalButton sincroPortalButton--secondary"
                            href="/admin/"
                        >
                            管理者コンソールを開く
                        </a>
                    )}
                    <button
                        type="button"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        onClick={handleLogout}
                        disabled={loggingOut}
                    >
                        {loggingOut ? "ログアウト中..." : "ログアウト"}
                    </button>
                </div>
            </section>

            <section className="sincroPortalCard" aria-labelledby="passkey-list-heading">
                <h2 id="passkey-list-heading">登録済み Passkey</h2>
                {statusMessage && (
                    <div className="sincroPortalBanner sincroPortalBanner--ok" role="status">
                        {statusMessage}
                    </div>
                )}
                {errorMessage && (
                    <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                        {errorMessage}
                    </div>
                )}
                {loading ? (
                    <p className="sincroPortalHint">Passkey 一覧を読み込んでいます...</p>
                ) : passkeys.length === 0 ? (
                    <p className="sincroPortalHint">登録済みの Passkey はありません。</p>
                ) : (
                    <ul className="sincroPortalList">
                        {passkeys.map((key) => (
                            <li key={key.credential_id} className="sincroPortalListItem">
                                <div>
                                    <div>
                                        <strong>{key.label || "名前未設定の Passkey"}</strong>{" "}
                                        {key.backup_state && (
                                            <span className="sincroPortalBadge">同期済み</span>
                                        )}
                                    </div>
                                    <div className="sincroPortalMeta">
                                        <span>登録: {formatJstDateTime(key.created_at)}</span>
                                        <span>最終利用: {formatJstDateTime(key.last_used_at)}</span>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="sincroPortalButton sincroPortalButton--danger"
                                    onClick={() => setDeletingTarget(key)}
                                    disabled={deletingBusy}
                                >
                                    削除
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                {passkeys.length === 1 && (
                    <p className="sincroPortalHint" style={{ marginTop: "10px" }}>
                        ロックアウト防止のため、最後の 1
                        件は削除できません。端末を入れ替える場合は先に新しい Passkey
                        を追加してください。
                    </p>
                )}
            </section>

            <section className="sincroPortalCard" aria-labelledby="add-passkey-heading">
                <h2 id="add-passkey-heading">新しい Passkey を追加</h2>
                <form className="sincroPortalForm" onSubmit={handleAddPasskey}>
                    <div className="sincroPortalField">
                        <label htmlFor={addLabelInputId}>Passkey のラベル（任意）</label>
                        <input
                            id={addLabelInputId}
                            type="text"
                            className="sincroPortalInput"
                            value={newLabel}
                            onChange={(event) => setNewLabel(event.target.value)}
                            maxLength={64}
                            placeholder="例: 予備の端末 / セキュリティキー"
                        />
                    </div>
                    <div className="sincroPortalActions">
                        <button
                            type="submit"
                            className="sincroPortalButton"
                            disabled={!passkeySupported || adding}
                        >
                            {adding ? "Passkey を追加しています..." : "この端末の Passkey を追加"}
                        </button>
                    </div>
                </form>
            </section>

            <ConfirmActionDialog
                open={deletingTarget !== undefined}
                title="Passkey を削除しますか？"
                description={`「${deletingTarget?.label || "名前未設定の Passkey"}」を削除すると、この Passkey ではサインインできなくなります。`}
                confirmLabel="削除する"
                pending={deletingBusy}
                onConfirm={handleConfirmDelete}
                onCancel={() => setDeletingTarget(undefined)}
            />
        </div>
    );
}
