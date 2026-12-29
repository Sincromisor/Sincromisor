import { useCallback, useEffect, useState } from "react";
import { fetchAuthMe, logoutSession } from "../../features/auth/authApiClient";
import {
    type AuthFragmentToken,
    consumeAuthFragmentFromLocation,
    resolveExplicitNextPath,
    resolveSafeNextPath,
} from "../../features/auth/authFragment";
import type { AuthMeResponse, AuthUser } from "../../features/auth/authSchemas";
import {
    formatAuthErrorMessage,
    isPasskeySupportedInBrowser,
    runPasskeyLogin,
} from "../../features/auth/passkeyCeremony";
import { InviteRegisterSection } from "./inviteRegisterSection";
import { PasskeyListSection } from "./passkeyListSection";

/**
 * `/auth/` ページのルートコンポーネント。
 *
 * 初回表示で URL フラグメント（`#bootstrap=` / `#invite=` / `#recovery=`）をメモリへ取り込んで履歴から消し、
 * `GET /api/v1/auth/me` の結果に応じて「無効通知」「サインイン・招待登録」「Passkey 管理」を切り替える。
 * 明示的な `?next=` 指定時はサインイン・登録完了後に自動で元の画面へ戻す。
 */
export function AuthPageApp() {
    const [fragmentToken, setFragmentToken] = useState<AuthFragmentToken | undefined>(() =>
        consumeAuthFragmentFromLocation(),
    );
    const [me, setMe] = useState<AuthMeResponse | undefined>(undefined);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | undefined>(undefined);
    const [loginBusy, setLoginBusy] = useState(false);
    const [switchingAccount, setSwitchingAccount] = useState(false);
    const [loginError, setLoginError] = useState<string | undefined>(undefined);
    const [notice, setNotice] = useState<string | undefined>(undefined);

    const passkeySupported = isPasskeySupportedInBrowser();
    const explicitNextPath = resolveExplicitNextPath(window.location.search);
    const nextPath = resolveSafeNextPath(window.location.search);

    const refreshAuthState = useCallback(async (signal?: AbortSignal) => {
        setLoading(true);
        setLoadError(undefined);
        try {
            const response = await fetchAuthMe(signal);
            setMe(response);
        } catch (error: unknown) {
            if (signal?.aborted) return;
            setLoadError(formatAuthErrorMessage(error));
        } finally {
            if (!signal?.aborted) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void refreshAuthState(controller.signal);
        return () => controller.abort();
    }, [refreshAuthState]);

    const handleAuthenticated = (user: AuthUser, message: string) => {
        setFragmentToken(undefined);
        setLoginError(undefined);
        if (explicitNextPath) {
            window.location.assign(explicitNextPath);
            return;
        }
        setNotice(message);
        setMe({
            mode: "passkey",
            initialized: true,
            authenticated: true,
            user,
        });
    };

    const handlePasskeyLogin = () => {
        setLoginBusy(true);
        setLoginError(undefined);
        setNotice(undefined);
        void runPasskeyLogin()
            .then((result) => {
                handleAuthenticated(result.user, "サインインしました。");
            })
            .catch((error: unknown) => {
                setLoginError(formatAuthErrorMessage(error));
            })
            .finally(() => {
                setLoginBusy(false);
            });
    };

    const handleUserUpdated = (updated: AuthUser) => {
        setMe((current) =>
            current ? { ...current, authenticated: true, user: updated } : current,
        );
    };

    const handleLoggedOut = (reason?: string) => {
        setNotice(reason ?? "ログアウトしました。");
        setMe((current) =>
            current
                ? { ...current, authenticated: false, user: undefined }
                : { mode: "passkey", initialized: true, authenticated: false, user: undefined },
        );
    };

    const handleLogoutForInvite = () => {
        setSwitchingAccount(true);
        setLoginError(undefined);
        void logoutSession()
            .then(() => {
                handleLoggedOut("ログアウトしました。招待・復旧リンクの登録を続けてください。");
            })
            .catch((error: unknown) => {
                setLoginError(formatAuthErrorMessage(error));
            })
            .finally(() => {
                setSwitchingAccount(false);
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
                    {me?.user?.role === "admin" && <a href="/admin/">管理者コンソール</a>}
                </nav>
            </header>

            <main>
                <h1 className="sincroPortalHeading">サインインと Passkey 管理</h1>

                {!passkeySupported && (
                    <div className="sincroPortalBanner sincroPortalBanner--warn" role="alert">
                        このブラウザーまたは接続経路では Passkey（WebAuthn）を利用できません。HTTPS
                        または localhost の対応ブラウザーからアクセスしてください。
                    </div>
                )}

                {notice && (
                    <div className="sincroPortalBanner sincroPortalBanner--ok" role="status">
                        {notice}
                    </div>
                )}

                {loading && <p className="sincroPortalHint">認証状態を確認しています...</p>}

                {!loading && loadError && (
                    <section className="sincroPortalCard">
                        <div className="sincroPortalBanner sincroPortalBanner--error" role="alert">
                            {loadError}
                        </div>
                        <button
                            type="button"
                            className="sincroPortalButton sincroPortalButton--secondary"
                            onClick={() => void refreshAuthState()}
                        >
                            再読み込み
                        </button>
                    </section>
                )}

                {!loading && me?.mode === "disabled" && (
                    <section className="sincroPortalCard">
                        <h2>認証機能は無効です</h2>
                        <p className="sincroPortalLead">
                            現在のサーバー構成では認証なし（ローカル既定モード）で動作しています。そのまま会話画面を利用できます。
                        </p>
                        <a className="sincroPortalButton" href="/simple-vrm/">
                            会話画面へ進む
                        </a>
                    </section>
                )}

                {!loading && me?.mode === "passkey" && me.authenticated && me.user && (
                    <div className="sincroPortalStack">
                        {fragmentToken && (
                            <section
                                className="sincroPortalBanner sincroPortalBanner--warn"
                                role="alert"
                            >
                                <p style={{ margin: "0 0 10px" }}>
                                    招待・復旧リンクを受け取りましたが、現在は「
                                    <strong>{me.user.display_name}</strong>
                                    」でサインイン中です。新しいアカウント登録や別端末の復旧を進めるには一度ログアウトしてください。
                                </p>
                                <div className="sincroPortalActions">
                                    <button
                                        type="button"
                                        className="sincroPortalButton"
                                        onClick={handleLogoutForInvite}
                                        disabled={switchingAccount}
                                    >
                                        {switchingAccount
                                            ? "ログアウト中..."
                                            : "ログアウトして手続きへ進む"}
                                    </button>
                                </div>
                            </section>
                        )}
                        <PasskeyListSection
                            user={me.user}
                            nextPath={nextPath}
                            passkeySupported={passkeySupported}
                            onUserUpdated={handleUserUpdated}
                            onLoggedOut={handleLoggedOut}
                        />
                    </div>
                )}

                {!loading && me?.mode === "passkey" && !me.authenticated && (
                    <div className="sincroPortalStack">
                        {me.initialized && (
                            <section
                                className="sincroPortalCard"
                                aria-labelledby="passkey-login-heading"
                            >
                                <h2 id="passkey-login-heading">Passkey でサインイン</h2>
                                {loginError && (
                                    <div
                                        className="sincroPortalBanner sincroPortalBanner--error"
                                        role="alert"
                                    >
                                        {loginError}
                                    </div>
                                )}
                                <div className="sincroPortalActions">
                                    <button
                                        type="button"
                                        className="sincroPortalButton"
                                        onClick={handlePasskeyLogin}
                                        disabled={!passkeySupported || loginBusy}
                                    >
                                        {loginBusy
                                            ? "Passkey を確認しています..."
                                            : "Passkey でサインイン"}
                                    </button>
                                </div>
                            </section>
                        )}

                        {!me.initialized && !fragmentToken && (
                            <div
                                className="sincroPortalBanner sincroPortalBanner--info"
                                role="status"
                            >
                                初回管理者がまだ登録されていません。サーバー CLI（sincro-rtc auth
                                create-bootstrap）で発行したリンクまたはトークンを使って登録してください。
                            </div>
                        )}

                        <InviteRegisterSection
                            initialFragment={fragmentToken}
                            initialized={me.initialized}
                            passkeySupported={passkeySupported}
                            onRegistered={(user) =>
                                handleAuthenticated(user, "Passkey を登録し、サインインしました。")
                            }
                        />
                    </div>
                )}
            </main>
        </div>
    );
}
