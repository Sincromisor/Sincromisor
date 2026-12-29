import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthApiError } from "../../auth/authApiClient";
import {
    createAdminInvite,
    createFamilyMemoryItem,
    deleteFamilyMemoryItem,
    fetchAdminUsers,
    fetchFamilyMemoryItems,
    patchAdminUser,
    revokeAdminUserSessions,
    upsertFamilyMember,
} from "../adminApiClient";
import {
    buildAbsoluteInviteUrl,
    evaluateAdminAccess,
    formatAdminErrorMessage,
    formatFamilyMemoryCategoryLabel,
    formatFamilyMemoryKindLabel,
} from "../adminGuard";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

describe("adminGuard", () => {
    it("auth/me の状態から disabled / redirect_to_auth / forbidden / allowed を判定する", () => {
        expect(
            evaluateAdminAccess({
                mode: "disabled",
                initialized: false,
                authenticated: false,
                user: undefined,
            }),
        ).toEqual({ state: "disabled" });

        expect(
            evaluateAdminAccess({
                mode: "passkey",
                initialized: true,
                authenticated: false,
                user: undefined,
            }),
        ).toEqual({ state: "redirect_to_auth" });

        const member = { user_id: "u-mem", display_name: "家族", role: "member" as const };
        expect(
            evaluateAdminAccess({
                mode: "passkey",
                initialized: true,
                authenticated: true,
                user: member,
            }),
        ).toEqual({ state: "forbidden", user: member });

        const admin = { user_id: "u-adm", display_name: "管理者", role: "admin" as const };
        expect(
            evaluateAdminAccess({
                mode: "passkey",
                initialized: true,
                authenticated: true,
                user: admin,
            }),
        ).toEqual({ state: "allowed", user: admin });
    });

    it("招待リンクの絶対 URL とエラー文言・種別ラベルを組み立てる", () => {
        expect(buildAbsoluteInviteUrl("https://home.example/", "/auth/#invite=tok")).toBe(
            "https://home.example/auth/#invite=tok",
        );
        expect(formatFamilyMemoryKindLabel("shared")).toBe("共有記憶");
        expect(formatFamilyMemoryKindLabel("self_note")).toBe("自己成長メモ");
        expect(formatAdminErrorMessage(new AuthApiError(503, "Unavailable"))).toContain(
            "AgentServer",
        );
    });
});

describe("adminApiClient", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("GET /api/v1/admin/users で disabled_at: null を undefined へ正規化する", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            jsonResponse({
                users: [
                    {
                        user_id: "usr-1",
                        display_name: "管理者",
                        role: "admin",
                        disabled_at: null,
                        created_at: "2026-12-28T00:00:00Z",
                        updated_at: "2026-12-28T00:00:00Z",
                        passkeys: [],
                    },
                ],
            }),
        );

        const users = await fetchAdminUsers();
        expect(users).toHaveLength(1);
        expect(users[0]?.disabled_at).toBeUndefined();
    });

    it("招待発行・ロール変更・家族プロフィール保存・記憶CRUDに same-origin と JSON Content-Type を付与する", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(
                jsonResponse(
                    {
                        token: "raw-tok",
                        path: "/auth/#invite=raw-tok",
                        invite: {
                            token_hash: "hash-1",
                            kind: "invite",
                            role: "member",
                            display_name_hint: "はなこ",
                            created_by: "usr-1",
                            expires_at: "2026-12-29T00:00:00Z",
                            created_at: "2026-12-28T00:00:00Z",
                        },
                    },
                    201,
                ),
            )
            .mockResolvedValueOnce(
                jsonResponse({
                    user: {
                        user_id: "usr-2",
                        display_name: "はなこ",
                        role: "guest",
                        disabled_at: null,
                        created_at: "2026-12-28T00:00:00Z",
                        updated_at: "2026-12-28T01:00:00Z",
                        passkeys: [],
                    },
                }),
            )
            .mockResolvedValueOnce(
                jsonResponse({
                    member: {
                        user_id: "usr-2",
                        display_name: "はなこ",
                        nickname: "はなちゃん",
                        relationship: "長女",
                        role: "guest",
                        created_at: "2026-12-28T00:00:00Z",
                        updated_at: "2026-12-28T01:00:00Z",
                    },
                }),
            )
            .mockResolvedValueOnce(
                jsonResponse(
                    {
                        item: {
                            kind: "shared",
                            id: "mem-1",
                            category: "fact",
                            content: "日曜日はカレーの日",
                            importance: 4,
                            created_at: "2026-12-28T00:00:00Z",
                            updated_at: "2026-12-28T00:00:00Z",
                        },
                    },
                    201,
                ),
            )
            .mockResolvedValueOnce(
                jsonResponse({
                    items: [
                        {
                            kind: "shared",
                            id: "mem-1",
                            category: "fact",
                            content: "日曜日はカレーの日",
                            importance: 4,
                            created_at: "2026-12-28T00:00:00Z",
                            updated_at: "2026-12-28T00:00:00Z",
                        },
                    ],
                    total: 1,
                    limit: 50,
                    offset: 0,
                }),
            )
            .mockResolvedValueOnce(jsonResponse({ deleted: true, id: "mem-1", kind: "shared" }));

        const invite = await createAdminInvite({ role: "member", displayNameHint: "はなこ" });
        expect(invite.path).toBe("/auth/#invite=raw-tok");

        const patched = await patchAdminUser("usr-2", { role: "guest" });
        expect(patched.role).toBe("guest");

        const profile = await upsertFamilyMember("usr-2", {
            display_name: "はなこ",
            nickname: "はなちゃん",
            relationship: "長女",
        });
        expect(profile.nickname).toBe("はなちゃん");

        const created = await createFamilyMemoryItem({
            kind: "shared",
            category: "fact",
            content: "日曜日はカレーの日",
            importance: 4,
        });
        expect(created.id).toBe("mem-1");

        const listed = await fetchFamilyMemoryItems({ kind: "shared", query: "カレー" });
        expect(listed.total).toBe(1);
        expect(fetchMock).toHaveBeenNthCalledWith(
            5,
            "/api/v1/admin/family-memory/items?kind=shared&query=%E3%82%AB%E3%83%AC%E3%83%BC",
            expect.objectContaining({ method: "GET", credentials: "same-origin" }),
        );

        await deleteFamilyMemoryItem("mem-1", "shared");
        expect(fetchMock).toHaveBeenNthCalledWith(
            6,
            "/api/v1/admin/family-memory/items/mem-1?kind=shared",
            expect.objectContaining({
                method: "DELETE",
                credentials: "same-origin",
                headers: expect.objectContaining({ "Content-Type": "application/json" }),
            }),
        );
    });

    it("管理者向け全セッション失効 API とカテゴリ日本語ラベル変換が正しく動作する", async () => {
        const fetchMock = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(jsonResponse({ user_id: "usr-2", revoked_sessions: 3 }));

        const result = await revokeAdminUserSessions("usr-2");
        expect(result).toEqual({ user_id: "usr-2", revoked_sessions: 3 });
        expect(fetchMock).toHaveBeenCalledWith(
            "/api/v1/admin/users/usr-2/revoke-sessions",
            expect.objectContaining({
                method: "POST",
                credentials: "same-origin",
                headers: expect.objectContaining({ "Content-Type": "application/json" }),
            }),
        );

        expect(formatFamilyMemoryCategoryLabel("fact")).toBe("事実（fact）");
        expect(formatFamilyMemoryCategoryLabel("preference")).toBe("好み（preference）");
        expect(formatFamilyMemoryCategoryLabel("custom-tag")).toBe("custom-tag");
    });
});
