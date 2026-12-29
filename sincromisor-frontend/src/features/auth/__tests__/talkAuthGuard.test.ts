import { describe, expect, it } from "vitest";
import { AuthApiError } from "../authApiClient";
import { formatAuthErrorMessage } from "../passkeyCeremony";
import {
    evaluateTalkAuthState,
    formatAuthRoleLabel,
    OBS_UNAUTHENTICATED_NOTICE,
    shouldRedirectOnRtcFailure,
    shouldRenderStartupDialog,
} from "../talkAuthGuard";

describe("talkAuthGuard", () => {
    it("SINCRO_AUTH_MODE=disabled では認証導線を出さず誘導もしない", () => {
        expect(
            evaluateTalkAuthState(
                {
                    mode: "disabled",
                    initialized: false,
                    authenticated: false,
                    user: undefined,
                },
                false,
            ),
        ).toEqual({ action: "none" });
    });

    it("passkey モードで未認証なら通常ブラウザーでは /auth/ へ誘導し、OBS ではリダイレクトしない", () => {
        const unauthenticated = {
            mode: "passkey" as const,
            initialized: true,
            authenticated: false,
            user: undefined,
        };
        expect(evaluateTalkAuthState(unauthenticated, false)).toEqual({
            action: "redirect_to_auth",
        });
        expect(evaluateTalkAuthState(unauthenticated, true)).toEqual({
            action: "obs_unauthenticated",
        });
    });

    it("passkey モードで認証済みなら通常ブラウザーではヘッダー表示、OBS では管理導線を重ねない", () => {
        const admin = {
            user_id: "usr-1",
            display_name: "管理者",
            role: "admin" as const,
        };
        const authenticated = {
            mode: "passkey" as const,
            initialized: true,
            authenticated: true,
            user: admin,
        };
        expect(evaluateTalkAuthState(authenticated, false)).toEqual({
            action: "show_header",
            user: admin,
        });
        expect(evaluateTalkAuthState(authenticated, true)).toEqual({
            action: "authenticated_obs",
            user: admin,
        });
    });

    it("RTC の 401 応答は通常ブラウザーで /auth/ 誘導対象とし、403 や OBS は対象外とする", () => {
        expect(shouldRedirectOnRtcFailure({ operation: "initial-offer", status: 401 }, false)).toBe(
            true,
        );
        expect(shouldRedirectOnRtcFailure({ operation: "candidate", status: 401 }, false)).toBe(
            true,
        );
        expect(shouldRedirectOnRtcFailure({ operation: "update-offer", status: 403 }, false)).toBe(
            false,
        );
        expect(shouldRedirectOnRtcFailure({ operation: "initial-offer", status: 401 }, true)).toBe(
            false,
        );
    });

    it("ロール表示名と 409/400/401 エラー文言を日本語で返す", () => {
        expect(formatAuthRoleLabel("admin")).toBe("管理者");
        expect(formatAuthRoleLabel("member")).toBe("メンバー");
        expect(formatAuthRoleLabel("guest")).toBe("ゲスト");
        expect(
            formatAuthErrorMessage(
                new AuthApiError(409, "Cannot remove the last passkey for this user."),
            ),
        ).toContain("最後の Passkey");
        expect(
            formatAuthErrorMessage(
                new AuthApiError(409, "Cannot demote or disable the last active administrator."),
            ),
        ).toContain("最後の有効な管理者");
        expect(
            formatAuthErrorMessage(new AuthApiError(400, "Invite token is invalid or expired.")),
        ).toContain("無効または期限切れ");
    });

    it("認証確認中やリダイレクト中は起動前ダイアログを抑止し、OBS 未認証案内文言を提供する", () => {
        expect(shouldRenderStartupDialog("checking")).toBe(false);
        expect(shouldRenderStartupDialog("redirecting")).toBe(false);
        expect(shouldRenderStartupDialog("ready")).toBe(true);
        expect(OBS_UNAUTHENTICATED_NOTICE).toContain("Passkey");
        expect(OBS_UNAUTHENTICATED_NOTICE).toContain("SINCRO_AUTH_MODE=disabled");
    });
});
