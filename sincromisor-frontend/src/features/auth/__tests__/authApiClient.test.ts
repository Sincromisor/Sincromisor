import { afterEach, describe, expect, it, vi } from "vitest";
import {
    deletePasskey,
    fetchAuthMe,
    fetchLoginOptions,
    fetchPasskeys,
    logoutSession,
} from "../authApiClient";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

describe("authApiClient", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("GET /api/v1/auth/me を Zod 検証し null の user を undefined へ正規化する", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
            jsonResponse({
                mode: "disabled",
                initialized: false,
                authenticated: false,
                user: null,
            }),
        );

        const me = await fetchAuthMe();
        expect(me).toEqual({
            mode: "disabled",
            initialized: false,
            authenticated: false,
            user: undefined,
        });
        expect(fetchMock).toHaveBeenCalledWith(
            "/api/v1/auth/me",
            expect.objectContaining({
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
            }),
        );
    });

    it("不正な auth/me 応答スキーマは例外で拒否する", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            jsonResponse({
                mode: "unknown-mode",
                initialized: false,
                authenticated: false,
                user: null,
            }),
        );

        await expect(fetchAuthMe()).rejects.toThrow();
    });

    it("POST /api/v1/auth/login/options は same-origin と JSON Content-Type を付与する", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
            jsonResponse({
                challenge_id: "chg-1",
                public_key: {
                    challenge: "Y2hhbGxlbmdl",
                    rpId: "localhost",
                    userVerification: "preferred",
                },
            }),
        );

        const options = await fetchLoginOptions();
        expect(options.challenge_id).toBe("chg-1");
        expect(options.public_key.rpId).toBe("localhost");
        expect(fetchMock).toHaveBeenCalledWith(
            "/api/v1/auth/login/options",
            expect.objectContaining({
                method: "POST",
                credentials: "same-origin",
                headers: expect.objectContaining({
                    "Content-Type": "application/json",
                }),
                body: "{}",
            }),
        );
    });

    it("DELETE /api/v1/auth/passkeys/:id にも CSRF 要件の Content-Type: application/json を付与する", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValue(new Response(null, { status: 204 }));

        await deletePasskey("cred-id-1");
        expect(fetchMock).toHaveBeenCalledWith(
            "/api/v1/auth/passkeys/cred-id-1",
            expect.objectContaining({
                method: "DELETE",
                credentials: "same-origin",
                headers: expect.objectContaining({
                    "Content-Type": "application/json",
                }),
            }),
        );
    });

    it("非 2xx 応答の detail / error の双方を AuthApiError へ取り込む", async () => {
        vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(
                jsonResponse({ detail: "Cannot remove the last passkey for this user." }, 409),
            )
            .mockResolvedValueOnce(jsonResponse({ error: "Forbidden" }, 403));

        await expect(deletePasskey("last-cred")).rejects.toMatchObject({
            name: "AuthApiError",
            status: 409,
            serverMessage: "Cannot remove the last passkey for this user.",
        });
        await expect(logoutSession()).rejects.toMatchObject({
            name: "AuthApiError",
            status: 403,
            serverMessage: "Forbidden",
        });
    });

    it("Passkey 一覧の last_used_at: null を undefined へ変換する", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            jsonResponse({
                passkeys: [
                    {
                        credential_id: "Y3JlZC0x",
                        label: "自宅PC",
                        transports: ["internal"],
                        backup_eligible: true,
                        backup_state: false,
                        created_at: "2026-12-28T00:00:00Z",
                        last_used_at: null,
                    },
                ],
            }),
        );

        const list = await fetchPasskeys();
        expect(list).toHaveLength(1);
        expect(list[0]?.last_used_at).toBeUndefined();
    });
});
