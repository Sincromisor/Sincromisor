import { type FormEvent, useEffect, useId, useState } from "react";
import {
    createAdminUserRecovery,
    patchAdminUser,
    revokeAdminUserPasskey,
} from "../../features/admin/adminApiClient";
import { buildAbsoluteInviteUrl, formatAdminErrorMessage } from "../../features/admin/adminGuard";
import type { AdminUserRecord, FamilyMemberProfile } from "../../features/admin/adminSchemas";
import { AuthApiError } from "../../features/auth/authApiClient";
import type { AuthRole, PasskeyRecord } from "../../features/auth/authSchemas";
import { ConfirmActionDialog } from "../../features/auth/react/confirmActionDialog";
import { formatAuthRoleLabel, formatJstDateTime } from "../../features/auth/talkAuthGuard";
import { MemberProfileForm } from "./memberProfileForm";

type MemberUserCardProps = {
    user: AdminUserRecord;
    familyProfile?: FamilyMemberProfile;
    familyMemoryAvailable: boolean;
    onUpdated: () => void;
    onIssuedRecovery: (link: { label: string; url: string }) => void;
    onForbidden: () => void;
};

/**
 * 1 ユーザー分のロール変更・無効化/再有効化・端末復旧リンク発行・Passkey 失効・
 * 家族キャラクター向けプロフィール編集をまとめたカード。
 */
export function MemberUserCard({
    user,
    familyProfile,
    familyMemoryAvailable,
    onUpdated,
    onIssuedRecovery,
    onForbidden,
}: MemberUserCardProps) {
    const [role, setRole] = useState<AuthRole>(user.role);
    const [busyAction, setBusyAction] = useState<string | undefined>(undefined);
    const [feedback, setFeedback] = useState<string | undefined>(undefined);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
    const [confirmDisable, setConfirmDisable] = useState(false);
    const [revokingKey, setRevokingKey] = useState<PasskeyRecord | undefined>(undefined);
    const roleId = useId();

    useEffect(() => {
        setRole(user.role);
    }, [user.role]);

    const handleApiError = (error: unknown) => {
        if (error instanceof AuthApiError && error.status === 403) {
            onForbidden();
            return;
        }
        setErrorMessage(formatAdminErrorMessage(error));
    };

    const handleRoleSave = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusyAction("role");
        setErrorMessage(undefined);
        setFeedback(undefined);
        void patchAdminUser(user.user_id, { role })
            .then(() => {
                setFeedback("ロールを更新しました。");
                onUpdated();
            })
            .catch(handleApiError)
            .finally(() => setBusyAction(undefined));
    };

    const handleToggleDisabled = (nextDisabled: boolean) => {
        setBusyAction("disable");
        setErrorMessage(undefined);
        setFeedback(undefined);
        void patchAdminUser(user.user_id, { disabled: nextDisabled })
            .then(() => {
                setFeedback(
                    nextDisabled
                        ? "アカウントを無効化しました。"
                        : "アカウントを再有効化しました。",
                );
                onUpdated();
            })
            .catch(handleApiError)
            .finally(() => {
                setBusyAction(undefined);
                setConfirmDisable(false);
            });
    };

    const handleIssueRecovery = () => {
        setBusyAction("recovery");
        setErrorMessage(undefined);
        setFeedback(undefined);
        void createAdminUserRecovery(user.user_id)
            .then((result) => {
                onIssuedRecovery({
                    label: `${user.display_name} の端末復旧リンク`,
                    url: buildAbsoluteInviteUrl(window.location.origin, result.path),
                });
                setFeedback("端末復旧リンクを発行しました。上の枠からコピーしてください。");
                onUpdated();
            })
            .catch(handleApiError)
            .finally(() => setBusyAction(undefined));
    };

    const handleConfirmRevokeKey = () => {
        if (!revokingKey) return;
        const credentialId = revokingKey.credential_id;
        setBusyAction("revoke-key");
        setErrorMessage(undefined);
        setFeedback(undefined);
        void revokeAdminUserPasskey(user.user_id, credentialId)
            .then(() => {
                setFeedback("Passkey を失効させました。");
                onUpdated();
            })
            .catch(handleApiError)
            .finally(() => {
                setBusyAction(undefined);
                setRevokingKey(undefined);
            });
    };

    const isDisabled = user.disabled_at !== undefined;

    return (
        <article className="adminUserCard">
            <div className="adminUserCard__header">
                <div>
                    <strong>{user.display_name}</strong>{" "}
                    <span className="sincroPortalBadge">{formatAuthRoleLabel(user.role)}</span>{" "}
                    {isDisabled && <span className="sincroPortalBadge">無効</span>}
                    <div className="sincroPortalMeta">
                        <span className="sincroPortalCode">{user.user_id}</span>
                        <span>作成: {formatJstDateTime(user.created_at)}</span>
                    </div>
                </div>
                <div className="sincroPortalActions">
                    {!isDisabled && (
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={handleIssueRecovery}
                            disabled={busyAction !== undefined}
                        >
                            端末復旧リンク発行
                        </button>
                    )}
                    <button
                        type="button"
                        className={
                            isDisabled
                                ? "sincroPortalButton sincroPortalButton--secondary"
                                : "sincroPortalButton sincroPortalButton--danger"
                        }
                        onClick={() =>
                            isDisabled ? handleToggleDisabled(false) : setConfirmDisable(true)
                        }
                        disabled={busyAction !== undefined}
                    >
                        {isDisabled ? "有効化" : "無効化"}
                    </button>
                </div>
            </div>

            {feedback && (
                <div className="sincroPortalBanner sincroPortalBanner--ok" role="status">
                    {feedback}
                </div>
            )}
            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {errorMessage}
                </div>
            )}

            <form className="adminFormGrid" onSubmit={handleRoleSave}>
                <div className="sincroPortalField">
                    <label htmlFor={roleId}>ロール</label>
                    <select
                        id={roleId}
                        className="sincroPortalSelect"
                        value={role}
                        onChange={(event) => {
                            const value = event.target.value;
                            if (value === "admin" || value === "member" || value === "guest") {
                                setRole(value);
                            }
                        }}
                    >
                        <option value="admin">管理者</option>
                        <option value="member">メンバー</option>
                        <option value="guest">ゲスト</option>
                    </select>
                </div>
                <div className="sincroPortalActions">
                    <button
                        type="submit"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        disabled={busyAction !== undefined || role === user.role}
                    >
                        ロールを保存
                    </button>
                </div>
            </form>

            {familyMemoryAvailable && (
                <MemberProfileForm
                    user={user}
                    familyProfile={familyProfile}
                    disabled={busyAction !== undefined}
                    onBusyChange={(busy) => {
                        setBusyAction(busy ? "profile" : undefined);
                        if (busy) {
                            setErrorMessage(undefined);
                            setFeedback(undefined);
                        }
                    }}
                    onSaved={(message) => {
                        setFeedback(message);
                        onUpdated();
                    }}
                    onError={handleApiError}
                />
            )}

            <div className="adminUserCard__subSection">
                <h3>登録済み Passkey（{user.passkeys.length} 件）</h3>
                {user.passkeys.length === 0 ? (
                    <p className="sincroPortalHint">Passkey が登録されていません。</p>
                ) : (
                    <ul className="sincroPortalList">
                        {user.passkeys.map((key) => (
                            <li key={key.credential_id} className="sincroPortalListItem">
                                <div>
                                    <strong>{key.label || "名前未設定の Passkey"}</strong>
                                    <div className="sincroPortalMeta">
                                        <span>登録: {formatJstDateTime(key.created_at)}</span>
                                        <span>最終利用: {formatJstDateTime(key.last_used_at)}</span>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="sincroPortalButton sincroPortalButton--danger"
                                    onClick={() => setRevokingKey(key)}
                                    disabled={busyAction !== undefined}
                                >
                                    失効
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <ConfirmActionDialog
                open={confirmDisable}
                title="ユーザーを無効化しますか？"
                description={`「${user.display_name}」を無効化すると、現在のセッションはすべて失効しサインインできなくなります。`}
                confirmLabel="無効化する"
                pending={busyAction === "disable"}
                onConfirm={() => handleToggleDisabled(true)}
                onCancel={() => setConfirmDisable(false)}
            />

            <ConfirmActionDialog
                open={revokingKey !== undefined}
                title="Passkey を失効させますか？"
                description={`「${revokingKey?.label || "名前未設定の Passkey"}」を失効させると、この鍵ではサインインできなくなります。`}
                confirmLabel="失効する"
                pending={busyAction === "revoke-key"}
                onConfirm={handleConfirmRevokeKey}
                onCancel={() => setRevokingKey(undefined)}
            />
        </article>
    );
}
