import { useCallback, useEffect, useState } from "react";
import {
    fetchAdminInvites,
    fetchAdminUsers,
    fetchFamilyMembers,
} from "../../features/admin/adminApiClient";
import { formatAdminErrorMessage, handleAdminAuthFailure } from "../../features/admin/adminGuard";
import type {
    AdminInviteRecord,
    AdminUserRecord,
    FamilyMemberProfile,
} from "../../features/admin/adminSchemas";
import { InvitePanel } from "./invitePanel";
import { MemberUserCard } from "./memberUserCard";

type MemberManagementTabProps = {
    isActive: boolean;
    onUnauthorized: () => void;
    onForbidden: () => void;
    onUsersLoaded?: (users: AdminUserRecord[]) => void;
};

/**
 * 管理者コンソールの「メンバー管理」タブ。
 * ユーザー・招待一覧と家族記憶メンバープロフィールを並列取得し、
 * AgentServer 未接続時でもユーザー・招待管理自体は継続できるよう分離して扱う。
 */
export function MemberManagementTab({
    isActive,
    onUnauthorized,
    onForbidden,
    onUsersLoaded,
}: MemberManagementTabProps) {
    const [users, setUsers] = useState<AdminUserRecord[]>([]);
    const [invites, setInvites] = useState<AdminInviteRecord[]>([]);
    const [familyProfiles, setFamilyProfiles] = useState<Map<string, FamilyMemberProfile>>(
        () => new Map(),
    );
    const [familyMemoryAvailable, setFamilyMemoryAvailable] = useState(true);
    const [familyNotice, setFamilyNotice] = useState<string | undefined>(undefined);
    const [loading, setLoading] = useState(true);
    const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
    const [issuedLink, setIssuedLink] = useState<{ label: string; url: string } | undefined>(
        undefined,
    );

    const loadAll = useCallback(
        async (signal?: AbortSignal) => {
            setLoading(true);
            setErrorMessage(undefined);
            try {
                const [userList, inviteList] = await Promise.all([
                    fetchAdminUsers(signal),
                    fetchAdminInvites(signal),
                ]);
                setUsers(userList);
                setInvites(inviteList);
                onUsersLoaded?.(userList);
            } catch (error: unknown) {
                if (signal?.aborted) return;
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setErrorMessage(formatAdminErrorMessage(error));
                setLoading(false);
                return;
            }

            try {
                const members = await fetchFamilyMembers(signal);
                setFamilyProfiles(new Map(members.map((member) => [member.user_id, member])));
                setFamilyMemoryAvailable(true);
                setFamilyNotice(undefined);
            } catch (error: unknown) {
                if (signal?.aborted) return;
                if (handleAdminAuthFailure(error, { onUnauthorized, onForbidden })) return;
                setFamilyMemoryAvailable(false);
                setFamilyNotice(formatAdminErrorMessage(error));
            } finally {
                if (!signal?.aborted) {
                    setLoading(false);
                }
            }
        },
        [onForbidden, onUnauthorized, onUsersLoaded],
    );

    useEffect(() => {
        if (!isActive) return;
        const controller = new AbortController();
        void loadAll(controller.signal);
        return () => controller.abort();
    }, [isActive, loadAll]);

    return (
        <div className="adminTabPanelBody">
            <InvitePanel
                invites={invites}
                issuedLink={issuedLink}
                onIssuedLink={setIssuedLink}
                onInvitesChanged={() => void loadAll()}
                onUnauthorized={onUnauthorized}
                onForbidden={onForbidden}
            />

            <section className="sincroPortalCard" aria-labelledby="admin-users-heading">
                <div className="adminUserCard__header" style={{ marginBottom: "12px" }}>
                    <h2 id="admin-users-heading" style={{ margin: 0 }}>
                        登録メンバー一覧
                    </h2>
                    <button
                        type="button"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        onClick={() => void loadAll()}
                        disabled={loading}
                    >
                        {loading ? "更新中..." : "一覧を更新"}
                    </button>
                </div>
                {errorMessage && (
                    <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                        {errorMessage}
                    </div>
                )}
                {familyNotice && (
                    <div className="sincroPortalBanner sincroPortalBanner--warn" role="status">
                        {familyNotice}（ユーザー・招待管理は引き続き利用できます）
                    </div>
                )}
                {loading && users.length === 0 ? (
                    <p className="sincroPortalHint">メンバー一覧を読み込んでいます...</p>
                ) : users.length === 0 ? (
                    <p className="sincroPortalHint">登録済みユーザーはいません。</p>
                ) : (
                    <div className="sincroPortalStack">
                        {users.map((user) => (
                            <MemberUserCard
                                key={user.user_id}
                                user={user}
                                familyProfile={familyProfiles.get(user.user_id)}
                                familyMemoryAvailable={familyMemoryAvailable}
                                onUpdated={() => void loadAll()}
                                onIssuedRecovery={setIssuedLink}
                                onUnauthorized={onUnauthorized}
                                onForbidden={onForbidden}
                            />
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}
