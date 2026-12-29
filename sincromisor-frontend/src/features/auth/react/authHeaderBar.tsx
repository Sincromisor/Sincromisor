import { useEffect, useState } from "react";
import { frontendLogger } from "../../../shared/logging/appLogger";
import { subscribeRtcAuthFailure } from "../../rtc/rtcAuthFailure";
import { fetchAuthMe, logoutSession } from "../authApiClient";
import { buildAuthRedirectUrl } from "../authFragment";
import {
    evaluateTalkAuthState,
    formatAuthRoleLabel,
    isObsBrowserEnvironment,
    OBS_UNAUTHENTICATED_NOTICE,
    shouldRedirectOnRtcFailure,
    type TalkAuthDecision,
    type TalkAuthGateState,
} from "../talkAuthGuard";

type AuthHeaderBarProps = {
    onAuthGateChange?: (state: TalkAuthGateState) => void;
};

/**
 * 会話画面ヘッダーに配置する軽量認証バー兼アクセスガード。
 *
 * `SINCRO_AUTH_MODE=disabled` または OBS 認証済み環境では何も描画せず、
 * 既定構成と配信画面の見た目に影響を与えない。
 * `passkey` モードで未認証または RTC API 401 を検知した場合は通常ブラウザーを `/auth/` へ誘導し、
 * OBS 未認証時は画面操作を妨げない軽量な案内のみを表示する。
 */
export function AuthHeaderBar({ onAuthGateChange }: AuthHeaderBarProps = {}) {
    const [decision, setDecision] = useState<TalkAuthDecision>({ action: "none" });
    const [loggingOut, setLoggingOut] = useState(false);

    useEffect(() => {
        const isObs = isObsBrowserEnvironment();
        const controller = new AbortController();

        const redirectToAuth = () => {
            onAuthGateChange?.("redirecting");
            window.location.assign(
                buildAuthRedirectUrl(window.location.pathname, window.location.search),
            );
        };

        const unsubscribeRtcFailure = subscribeRtcAuthFailure((failure) => {
            if (shouldRedirectOnRtcFailure(failure, isObs)) {
                redirectToAuth();
            }
        });

        void fetchAuthMe(controller.signal)
            .then((me) => {
                const nextDecision = evaluateTalkAuthState(me, isObs);
                setDecision(nextDecision);
                if (nextDecision.action === "redirect_to_auth") {
                    redirectToAuth();
                    return;
                }
                onAuthGateChange?.("ready");
            })
            .catch((error: unknown) => {
                if (controller.signal.aborted) return;
                // Vite 単体開発など /api/v1/auth/me が存在しない環境では従来通り無認証として扱う。
                frontendLogger.debug("Auth state lookup skipped on talk page.", { error });
                setDecision({ action: "none" });
                onAuthGateChange?.("ready");
            });

        return () => {
            controller.abort();
            unsubscribeRtcFailure();
        };
    }, [onAuthGateChange]);

    if (decision.action === "obs_unauthenticated") {
        return (
            <div className="sincroAuthHeaderBar--notice" role="status">
                {OBS_UNAUTHENTICATED_NOTICE}
            </div>
        );
    }

    if (decision.action !== "show_header") {
        return null;
    }

    const { user } = decision;
    const handleLogout = () => {
        if (loggingOut) return;
        setLoggingOut(true);
        void logoutSession()
            .catch((error: unknown) => {
                frontendLogger.warn("Logout request failed before redirect.", { error });
            })
            .finally(() => {
                window.location.assign("/auth/");
            });
    };

    return (
        <nav className="sincroAuthHeaderBar" aria-label="アカウント操作">
            <span className="sincroAuthHeaderBar__user" title={user.display_name}>
                <span className="sincroAuthHeaderBar__name">{user.display_name}</span>
                <span className="sincroAuthHeaderBar__role">{formatAuthRoleLabel(user.role)}</span>
            </span>
            <a className="sincroAuthHeaderBar__link" href="/auth/">
                Passkey
            </a>
            {user.role === "admin" && (
                <a className="sincroAuthHeaderBar__link" href="/admin/">
                    管理
                </a>
            )}
            <button
                type="button"
                className="sincroAuthHeaderBar__button"
                onClick={handleLogout}
                disabled={loggingOut}
            >
                {loggingOut ? "終了中..." : "ログアウト"}
            </button>
        </nav>
    );
}
