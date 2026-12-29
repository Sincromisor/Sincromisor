import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { createAdminInvite, revokeAdminInvite } from "../../features/admin/adminApiClient";
import {
    buildAbsoluteInviteUrl,
    formatAdminErrorMessage,
    formatInviteKindLabel,
    handleAdminAuthFailure,
} from "../../features/admin/adminGuard";
import type { AdminInviteRecord } from "../../features/admin/adminSchemas";
import type { AuthRole } from "../../features/auth/authSchemas";
import { formatAuthRoleLabel, formatJstDateTime } from "../../features/auth/talkAuthGuard";

type InvitePanelProps = {
    invites: AdminInviteRecord[];
    issuedLink?: { label: string; url: string };
    onIssuedLink: (link: { label: string; url: string }) => void;
    onInvitesChanged: () => void;
    onUnauthorized: () => void;
    onForbidden: () => void;
};

/**
 * 家族メンバー招待リンクの発行、発行直後の URL コピー、および未使用トークン一覧・失効を扱うパネル。
 * 生トークンは発行応答の 1 回だけ画面上へ表示し、一覧にはハッシュ由来のメタ情報のみを表示する。
 */
export function InvitePanel({
    invites,
    issuedLink,
    onIssuedLink,
    onInvitesChanged,
    onUnauthorized,
    onForbidden,
}: InvitePanelProps) {
    const [role, setRole] = useState<AuthRole>("member");
    const [displayNameHint, setDisplayNameHint] = useState("");
    const [creating, setCreating] = useState(false);
    const [revokingHash, setRevokingHash] = useState<string | undefined>(undefined);
    const [copied, setCopied] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

    const roleSelectId = useId();
    const hintInputId = useId();
    const copyBoxRef = useRef<HTMLDivElement>(null);

    // 招待リンクや別ユーザーの端末復旧リンクへ切り替わった際はコピー済み表示を必ず初期化し、発行枠へ視線を誘導する。
    useEffect(() => {
        setCopied(false);
        if (issuedLink?.url) {
            copyBoxRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    }, [issuedLink?.url]);

    const handleCreateInvite = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setCreating(true);
        setErrorMessage(undefined);
        setCopied(false);
        void createAdminInvite({
            role,
            displayNameHint: displayNameHint.trim() || undefined,
        })
            .then((result) => {
                const url = buildAbsoluteInviteUrl(window.location.origin, result.path);
                onIssuedLink({ label: "家族招待リンク", url });
                setDisplayNameHint("");
                onInvitesChanged();
            })
            .catch((error: unknown) => {
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
            })
            .finally(() => {
                setCreating(false);
            });
    };

    const handleCopy = () => {
        if (!issuedLink) return;
        void navigator.clipboard
            .writeText(issuedLink.url)
            .then(() => {
                setCopied(true);
            })
            .catch(() => {
                setErrorMessage(
                    "クリップボードへのコピーに失敗しました。URL を手動で選択してください。",
                );
            });
    };

    const handleRevoke = (tokenHash: string) => {
        setRevokingHash(tokenHash);
        setErrorMessage(undefined);
        void revokeAdminInvite(tokenHash)
            .then(() => {
                onInvitesChanged();
            })
            .catch((error: unknown) => {
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
            })
            .finally(() => {
                setRevokingHash(undefined);
            });
    };

    return (
        <section className="sincroPortalCard" aria-labelledby="admin-invite-heading">
            <h2 id="admin-invite-heading">家族招待リンクの発行</h2>
            {errorMessage && (
                <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                    {errorMessage}
                </div>
            )}
            {issuedLink && (
                <div
                    ref={copyBoxRef}
                    className="adminCopyBox"
                    role="status"
                    style={{ marginBottom: "16px" }}
                >
                    <strong>{issuedLink.label}を発行しました（一度だけ表示されます）</strong>
                    <input
                        type="text"
                        className="sincroPortalInput sincroPortalCode"
                        value={issuedLink.url}
                        readOnly
                        aria-label="発行されたリンク URL"
                    />
                    <div className="sincroPortalActions">
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={handleCopy}
                        >
                            {copied ? "コピーしました" : "リンクをコピー"}
                        </button>
                    </div>
                </div>
            )}
            <form className="sincroPortalForm" onSubmit={handleCreateInvite}>
                <div className="adminFormGrid">
                    <div className="sincroPortalField">
                        <label htmlFor={roleSelectId}>招待ロール</label>
                        <select
                            id={roleSelectId}
                            className="sincroPortalSelect"
                            value={role}
                            onChange={(event) => {
                                const value = event.target.value;
                                if (value === "admin" || value === "member" || value === "guest") {
                                    setRole(value);
                                }
                            }}
                        >
                            <option value="member">メンバー</option>
                            <option value="guest">ゲスト</option>
                            <option value="admin">管理者</option>
                        </select>
                    </div>
                    <div className="sincroPortalField">
                        <label htmlFor={hintInputId}>表示名の候補（任意）</label>
                        <input
                            id={hintInputId}
                            type="text"
                            className="sincroPortalInput"
                            value={displayNameHint}
                            onChange={(event) => setDisplayNameHint(event.target.value)}
                            maxLength={64}
                            placeholder="例: はなこ"
                        />
                    </div>
                    <div className="sincroPortalActions">
                        <button type="submit" className="sincroPortalButton" disabled={creating}>
                            {creating ? "発行中..." : "招待リンクを発行"}
                        </button>
                    </div>
                </div>
            </form>

            {invites.length > 0 && (
                <div style={{ marginTop: "18px" }}>
                    <h3>有効な未使用リンク</h3>
                    <ul className="sincroPortalList">
                        {invites.map((invite) => (
                            <li key={invite.token_hash} className="sincroPortalListItem">
                                <div>
                                    <div>
                                        <span className="sincroPortalBadge">
                                            {formatInviteKindLabel(invite.kind)}
                                        </span>{" "}
                                        <span className="sincroPortalBadge">
                                            {formatAuthRoleLabel(invite.role)}
                                        </span>{" "}
                                        {invite.display_name_hint && (
                                            <strong>{invite.display_name_hint}</strong>
                                        )}
                                    </div>
                                    <div className="sincroPortalMeta">
                                        <span>
                                            有効期限: {formatJstDateTime(invite.expires_at)}
                                        </span>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="sincroPortalButton sincroPortalButton--secondary"
                                    onClick={() => handleRevoke(invite.token_hash)}
                                    disabled={revokingHash === invite.token_hash}
                                >
                                    失効
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}
