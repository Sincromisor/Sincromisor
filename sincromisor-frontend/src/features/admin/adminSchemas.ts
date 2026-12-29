import { z } from "zod";
import { authRoleSchema, inviteKindSchema, passkeyRecordSchema } from "../auth/authSchemas";

/** 管理者向けユーザー一覧の 1 件分スキーマ。外部境界の `disabled_at: null` を `undefined` へ正規化する。 */
export const adminUserRecordSchema = z
    .object({
        user_id: z.string(),
        display_name: z.string(),
        role: authRoleSchema,
        disabled_at: z.string().nullable(),
        created_at: z.string(),
        updated_at: z.string(),
        passkeys: z.array(passkeyRecordSchema),
    })
    .transform((value) => ({
        user_id: value.user_id,
        display_name: value.display_name,
        role: value.role,
        disabled_at: value.disabled_at ?? undefined,
        created_at: value.created_at,
        updated_at: value.updated_at,
        passkeys: value.passkeys,
    }));

/** `GET /api/v1/admin/users` の応答スキーマ。 */
export const adminUsersResponseSchema = z.object({
    users: z.array(adminUserRecordSchema),
});

/** `PATCH /api/v1/admin/users/:id` の応答スキーマ。 */
export const adminUserPatchResponseSchema = z.object({
    user: adminUserRecordSchema,
});

/** 発行済み・有効な招待・復旧トークン記録のスキーマ。 */
export const adminInviteRecordSchema = z.object({
    token_hash: z.string(),
    kind: inviteKindSchema,
    target_user_id: z.string().optional(),
    role: authRoleSchema,
    display_name_hint: z.string(),
    created_by: z.string(),
    expires_at: z.string(),
    created_at: z.string(),
});

/** `GET /api/v1/admin/invites` の応答スキーマ。 */
export const adminInvitesResponseSchema = z.object({
    invites: z.array(adminInviteRecordSchema),
});

/** 招待・端末復旧リンク発行応答スキーマ。生トークンは発行直後の 1 回だけ返却される。 */
export const adminCreateInviteResponseSchema = z.object({
    token: z.string(),
    path: z.string(),
    invite: adminInviteRecordSchema,
});

/** `POST /api/v1/admin/users/:id/revoke-sessions` の応答スキーマ。 */
export const adminRevokeSessionsResponseSchema = z.object({
    user_id: z.string(),
    revoked_sessions: z.number().int().nonnegative(),
});

/** 家族記憶の 4 種別。 */
export const familyMemoryKindSchema = z.enum(["shared", "member", "episode", "self_note"]);

/** 家族記憶カテゴリ候補。自由入力の既存値も保持しつつ UI の選択肢として提供する。 */
export const FAMILY_MEMORY_CATEGORIES = [
    "fact",
    "event",
    "rule",
    "topic",
    "preference",
    "profile",
] as const;

/** 管理 API が返す家族記憶アイテムの判別共用体スキーマ。 */
export const familyMemoryItemSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("shared"),
        id: z.string(),
        category: z.string(),
        content: z.string(),
        importance: z.number().int(),
        source_session_id: z.string().optional(),
        created_at: z.string(),
        updated_at: z.string(),
    }),
    z.object({
        kind: z.literal("member"),
        id: z.string(),
        user_id: z.string(),
        category: z.string(),
        content: z.string(),
        importance: z.number().int(),
        source_session_id: z.string().optional(),
        created_at: z.string(),
        updated_at: z.string(),
    }),
    z.object({
        kind: z.literal("episode"),
        id: z.string(),
        session_id: z.string(),
        speaker_user_id: z.string(),
        occurred_at: z.string(),
        summary: z.string(),
        keywords: z.string(),
        created_at: z.string(),
    }),
    z.object({
        kind: z.literal("self_note"),
        id: z.string(),
        content: z.string(),
        importance: z.number().int(),
        created_at: z.string(),
        updated_at: z.string(),
    }),
]);

/** `GET /api/v1/admin/family-memory/items` の応答スキーマ。 */
export const familyMemoryItemsResponseSchema = z.object({
    items: z.array(familyMemoryItemSchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
});

/** `POST` / `PATCH /api/v1/admin/family-memory/items` の単体応答スキーマ。 */
export const familyMemoryItemSingleResponseSchema = z.object({
    item: familyMemoryItemSchema,
});

/** `DELETE /api/v1/admin/family-memory/items/:id` の応答スキーマ。 */
export const familyMemoryDeleteResponseSchema = z.object({
    deleted: z.boolean(),
    id: z.string(),
    kind: familyMemoryKindSchema,
});

/** `family_members` プロフィール 1 件分のスキーマ。 */
export const familyMemberProfileSchema = z.object({
    user_id: z.string(),
    display_name: z.string(),
    nickname: z.string().optional(),
    relationship: z.string().optional(),
    role: authRoleSchema,
    created_at: z.string(),
    updated_at: z.string(),
});

/** `GET /api/v1/admin/family-memory/members` の応答スキーマ。 */
export const familyMembersResponseSchema = z.object({
    members: z.array(familyMemberProfileSchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
});

/** `PUT /api/v1/admin/family-memory/members/:userId` の応答スキーマ。 */
export const familyMemberSingleResponseSchema = z.object({
    member: familyMemberProfileSchema,
});

export type AdminUserRecord = z.infer<typeof adminUserRecordSchema>;
export type AdminInviteRecord = z.infer<typeof adminInviteRecordSchema>;
export type AdminCreateInviteResponse = z.infer<typeof adminCreateInviteResponseSchema>;
export type AdminRevokeSessionsResponse = z.infer<typeof adminRevokeSessionsResponseSchema>;
export type FamilyMemoryKind = z.infer<typeof familyMemoryKindSchema>;
export type FamilyMemoryItem = z.infer<typeof familyMemoryItemSchema>;
export type FamilyMemoryItemsResponse = z.infer<typeof familyMemoryItemsResponseSchema>;
export type FamilyMemberProfile = z.infer<typeof familyMemberProfileSchema>;
