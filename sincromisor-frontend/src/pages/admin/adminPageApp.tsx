import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import {
    type AdminAccessDecision,
    evaluateAdminAccess,
    formatAdminErrorMessage,
} from "../../features/admin/adminGuard";
import type { AdminUserRecord } from "../../features/admin/adminSchemas";
import { fetchAuthMe, logoutSession } from "../../features/auth/authApiClient";
import { buildAuthRedirectUrl } from "../../features/auth/authFragment";
import { formatAuthRoleLabel } from "../../features/auth/talkAuthGuard";
import { FamilyMemoryTab } from "./familyMemoryTab";
import { MemberManagementTab } from "./memberManagementTab";

type AdminTabId = "members" | "memory";

const ADMIN_TABS: ReadonlyArray<{ id: AdminTabId; label: string }> = [
    { id: "members", label: "メンバー管理" },
    { id: "memory", label: "家族記憶メンテナンス" },
] as const;

/**
 * `/admin/` ページのルートコンポーネント。
 *
 * `GET /api/v1/auth/me` で認証モードと `admin` ロールを判定し、
 * 未認証は `/auth/` へ誘導、非 `admin` または 403 応答時はアクセス不可画面を表示する。
 */
export function AdminPageApp() {
    const [decision, setDecision] = useState<AdminAccessDecision | undefined>(undefined);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | undefined>(undefined);
    const [activeTab, setActiveTab] = useState<AdminTabId>("members");
    const [users, setUsers] = useState<AdminUserRecord[]>([]);
    const [loggingOut, setLoggingOut] = useState(false);

    const membersTabRef = useRef<HTMLButtonElement>(null);
    const memoryTabRef = useRef<HTMLButtonElement>(null);

    const checkAccess = useCallback(async (signal?: AbortSignal) => {
        setLoading(true);
        setLoadError(undefined);
        try {
            const me = await fetchAuthMe(signal);
            const nextDecision = evaluateAdminAccess(me);
            if (nextDecision.state === "redirect_to_auth") {
                window.location.assign(
                    buildAuthRedirectUrl(window.location.pathname, window.location.search),
                );
                return;
            }
            setDecision(nextDecision);
        } catch (error: unknown) {
            if (signal?.aborted) return;
            setLoadError(formatAdminErrorMessage(error));
        } finally {
            if (!signal?.aborted) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void checkAccess(controller.signal);
        return () => controller.abort();
    }, [checkAccess]);

    const handleUnauthorized = useCallback(() => {
        window.location.assign(
            buildAuthRedirectUrl(window.location.pathname, window.location.search),
        );
    }, []);

    const handleForbidden = useCallback(() => {
        setDecision((current) => {
            if (current && (current.state === "allowed" || current.state === "forbidden")) {
                return { state: "forbidden", user: current.user };
            }
            return {
                state: "forbidden",
                user: { user_id: "", display_name: "ログイン中ユーザー", role: "member" },
            };
        });
    }, []);

    const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const currentIndex = ADMIN_TABS.findIndex((tab) => tab.id === activeTab);
        let nextIndex: number | undefined;
        if (event.key === "ArrowRight") {
            nextIndex = (currentIndex + 1) % ADMIN_TABS.length;
        } else if (event.key === "ArrowLeft") {
            nextIndex = (currentIndex - 1 + ADMIN_TABS.length) % ADMIN_TABS.length;
        } else if (event.key === "Home") {
            nextIndex = 0;
        } else if (event.key === "End") {
            nextIndex = ADMIN_TABS.length - 1;
        }
        if (nextIndex === undefined) return;
        event.preventDefault();
        const nextTab = ADMIN_TABS[nextIndex];
        if (!nextTab) return;
        setActiveTab(nextTab.id);
        const ref = nextTab.id === "members" ? membersTabRef : memoryTabRef;
        ref.current?.focus();
    };

    const handleLogout = () => {
        setLoggingOut(true);
        void logoutSession().finally(() => {
            window.location.assign("/auth/");
        });
    };

    return (
        <div className="sincroPortalShell">
            <header className="sincroPortalHeader">
                <a className="sincroPortalBrand" href="/" aria-label="Sincromisor トップ">
                    <img src="/logo.svg" alt="Sincromisor" />
                </a>
                <nav className="sincroPortalNav" aria-label="ページ移動">
                    <a href="/">トップ</a>
                    <a href="/simple-vrm/">会話画面</a>
                    <a href="/auth/">Passkey 管理</a>
                    {decision?.state === "allowed" && (
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={handleLogout}
                            disabled={loggingOut}
                        >
                            ログアウト
                        </button>
                    )}
                </nav>
            </header>

            <main>
                <h1 className="sincroPortalHeading">管理者コンソール</h1>

                {loading && <p className="sincroPortalHint">権限を確認しています...</p>}

                {!loading && loadError && (
                    <section className="sincroPortalCard">
                        <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                            {loadError}
                        </div>
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={() => void checkAccess()}
                        >
                            再読み込み
                        </button>
                    </section>
                )}

                {!loading && decision?.state === "disabled" && (
                    <section className="sincroPortalCard">
                        <h2>管理者コンソールは無効です</h2>
                        <p className="sincroPortalLead">
                            現在のサーバー構成では認証なし（SINCRO_AUTH_MODE=disabled）で動作しているため、メンバー管理および管理者コンソールは無効です。
                        </p>
                        <a className="sincroPortalButton" href="/simple-vrm/">
                            会話画面へ戻る
                        </a>
                    </section>
                )}

                {!loading && decision?.state === "forbidden" && (
                    <section className="sincroPortalCard" role="alert">
                        <h2>アクセスできません（管理者権限が必要です）</h2>
                        <p className="sincroPortalLead">
                            現在のアカウント（{decision.user.display_name} /{" "}
                            {formatAuthRoleLabel(decision.user.role)}
                            ）には管理者権限がありません。管理者ロールのアカウントでサインインしてください。
                        </p>
                        <div className="sincroPortalActions">
                            <a className="sincroPortalButton" href="/simple-vrm/">
                                会話画面へ戻る
                            </a>
                            <a
                                className="sincroPortalButton sincroPortalButton--secondary"
                                href="/auth/"
                            >
                                アカウントを切り替える
                            </a>
                        </div>
                    </section>
                )}

                {!loading && decision?.state === "allowed" && (
                    <>
                        <div
                            className="adminTabList"
                            role="tablist"
                            aria-label="管理機能"
                            onKeyDown={handleTabKeyDown}
                        >
                            <button
                                ref={membersTabRef}
                                id="admin-tab-members"
                                type="button"
                                role="tab"
                                aria-selected={activeTab === "members"}
                                tabIndex={activeTab === "members" ? 0 : -1}
                                onClick={() => setActiveTab("members")}
                            >
                                メンバー管理
                            </button>
                            <button
                                ref={memoryTabRef}
                                id="admin-tab-memory"
                                type="button"
                                role="tab"
                                aria-selected={activeTab === "memory"}
                                tabIndex={activeTab === "memory" ? 0 : -1}
                                onClick={() => setActiveTab("memory")}
                            >
                                家族記憶メンテナンス
                            </button>
                        </div>

                        <div
                            role="tabpanel"
                            aria-labelledby="admin-tab-members"
                            hidden={activeTab !== "members"}
                        >
                            <MemberManagementTab
                                isActive={activeTab === "members"}
                                onUnauthorized={handleUnauthorized}
                                onForbidden={handleForbidden}
                                onUsersLoaded={setUsers}
                            />
                        </div>
                        <div
                            role="tabpanel"
                            aria-labelledby="admin-tab-memory"
                            hidden={activeTab !== "memory"}
                        >
                            <FamilyMemoryTab
                                users={users}
                                onUnauthorized={handleUnauthorized}
                                onForbidden={handleForbidden}
                            />
                        </div>
                    </>
                )}
            </main>
        </div>
    );
}
