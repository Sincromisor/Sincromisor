import { requestAuthJson, requestAuthNoContent } from "../auth/authApiClient";
import type { AuthRole } from "../auth/authSchemas";
import {
    type AdminCreateInviteResponse,
    type AdminInviteRecord,
    type AdminRevokeSessionsResponse,
    type AdminUserRecord,
    adminCreateInviteResponseSchema,
    adminInvitesResponseSchema,
    adminRevokeSessionsResponseSchema,
    adminUserPatchResponseSchema,
    adminUsersResponseSchema,
    type FamilyMemberProfile,
    type FamilyMemoryItem,
    type FamilyMemoryItemsResponse,
    type FamilyMemoryKind,
    familyMemberSingleResponseSchema,
    familyMembersResponseSchema,
    familyMemoryDeleteResponseSchema,
    familyMemoryItemSingleResponseSchema,
    familyMemoryItemsResponseSchema,
} from "./adminSchemas";

/** 家族記憶の新規作成入力。種別ごとに必須フィールドを厳格に区別する。 */
export type CreateFamilyMemoryPayload =
    | {
          kind: "shared";
          category: string;
          content: string;
          importance: number;
      }
    | {
          kind: "member";
          user_id: string;
          category: string;
          content: string;
          importance: number;
      }
    | {
          kind: "episode";
          speaker_user_id: string;
          summary: string;
          keywords?: string;
      }
    | {
          kind: "self_note";
          content: string;
          importance: number;
      };

/** 家族記憶の部分更新入力。 */
export type UpdateFamilyMemoryPayload = {
    kind: FamilyMemoryKind;
    category?: string;
    content?: string;
    importance?: number;
    summary?: string;
    keywords?: string;
};

/** 家族記憶一覧取得の絞り込み条件。 */
export type FamilyMemoryFilter = {
    kind?: FamilyMemoryKind;
    userId?: string;
    query?: string;
    limit?: number;
    offset?: number;
};

/** 登録ユーザーと Passkey 一覧を取得する。 */
export async function fetchAdminUsers(signal?: AbortSignal): Promise<AdminUserRecord[]> {
    const data = await requestAuthJson(
        "/api/v1/admin/users",
        { method: "GET", signal },
        adminUsersResponseSchema,
    );
    return data.users;
}

/** ユーザーの表示名・ロール・有効/無効状態を更新する。最後の admin 変更時は HTTP 409 が返る。 */
export async function patchAdminUser(
    userId: string,
    patch: { display_name?: string; role?: AuthRole; disabled?: boolean },
): Promise<AdminUserRecord> {
    const data = await requestAuthJson(
        `/api/v1/admin/users/${encodeURIComponent(userId)}`,
        { method: "PATCH", body: patch },
        adminUserPatchResponseSchema,
    );
    return data.user;
}

/** 指定ユーザーの Passkey を管理者が失効させる。最後の 1 件の場合は HTTP 409 が返る。 */
export function revokeAdminUserPasskey(userId: string, credentialId: string): Promise<void> {
    return requestAuthNoContent(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/passkeys/${encodeURIComponent(credentialId)}`,
        { method: "DELETE" },
    );
}

/** 既存ユーザー向けの端末復旧リンクを発行する。 */
export function createAdminUserRecovery(userId: string): Promise<AdminCreateInviteResponse> {
    return requestAuthJson(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/recovery`,
        { method: "POST", body: {} },
        adminCreateInviteResponseSchema,
    );
}

/** 指定ユーザーの全アクティブセッションを管理者権限で一括失効する。 */
export function revokeAdminUserSessions(userId: string): Promise<AdminRevokeSessionsResponse> {
    return requestAuthJson(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
        { method: "POST", body: {} },
        adminRevokeSessionsResponseSchema,
    );
}

/** 未使用かつ有効期限内の招待・復旧トークン一覧を取得する。 */
export async function fetchAdminInvites(signal?: AbortSignal): Promise<AdminInviteRecord[]> {
    const data = await requestAuthJson(
        "/api/v1/admin/invites",
        { method: "GET", signal },
        adminInvitesResponseSchema,
    );
    return data.invites;
}

/** 新規家族メンバー向けの招待リンクを発行する。 */
export function createAdminInvite(params: {
    role: AuthRole;
    displayNameHint?: string;
}): Promise<AdminCreateInviteResponse> {
    return requestAuthJson(
        "/api/v1/admin/invites",
        {
            method: "POST",
            body: {
                kind: "invite",
                role: params.role,
                display_name_hint: params.displayNameHint ?? "",
            },
        },
        adminCreateInviteResponseSchema,
    );
}

/** 未使用の招待・復旧トークンをハッシュ指定で失効させる。 */
export function revokeAdminInvite(tokenHash: string): Promise<void> {
    return requestAuthNoContent(`/api/v1/admin/invites/${encodeURIComponent(tokenHash)}`, {
        method: "DELETE",
    });
}

/** 家族記憶プロキシ経由で記憶一覧または FTS5 検索結果を取得する。 */
export function fetchFamilyMemoryItems(
    filter: FamilyMemoryFilter,
    signal?: AbortSignal,
): Promise<FamilyMemoryItemsResponse> {
    const params = new URLSearchParams();
    if (filter.kind) params.set("kind", filter.kind);
    if (filter.userId) params.set("user_id", filter.userId);
    if (filter.query && filter.query.trim() !== "") params.set("query", filter.query.trim());
    if (filter.limit !== undefined) params.set("limit", String(filter.limit));
    if (filter.offset !== undefined) params.set("offset", String(filter.offset));
    const query = params.toString();
    const url =
        query === ""
            ? "/api/v1/admin/family-memory/items"
            : `/api/v1/admin/family-memory/items?${query}`;
    return requestAuthJson(url, { method: "GET", signal }, familyMemoryItemsResponseSchema);
}

/** 家族記憶アイテムを新規作成する。 */
export async function createFamilyMemoryItem(
    payload: CreateFamilyMemoryPayload,
): Promise<FamilyMemoryItem> {
    const data = await requestAuthJson(
        "/api/v1/admin/family-memory/items",
        { method: "POST", body: payload },
        familyMemoryItemSingleResponseSchema,
    );
    return data.item;
}

/** 家族記憶アイテムを部分更新する。 */
export async function updateFamilyMemoryItem(
    id: string,
    patch: UpdateFamilyMemoryPayload,
): Promise<FamilyMemoryItem> {
    const data = await requestAuthJson(
        `/api/v1/admin/family-memory/items/${encodeURIComponent(id)}`,
        { method: "PATCH", body: patch },
        familyMemoryItemSingleResponseSchema,
    );
    return data.item;
}

/** 家族記憶アイテムを論理削除する。 */
export async function deleteFamilyMemoryItem(id: string, kind: FamilyMemoryKind): Promise<void> {
    await requestAuthJson(
        `/api/v1/admin/family-memory/items/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind)}`,
        { method: "DELETE" },
        familyMemoryDeleteResponseSchema,
    );
}

/** 家族キャラクター向けのメンバープロフィール一覧を取得する。 */
export async function fetchFamilyMembers(signal?: AbortSignal): Promise<FamilyMemberProfile[]> {
    const data = await requestAuthJson(
        "/api/v1/admin/family-memory/members",
        { method: "GET", signal },
        familyMembersResponseSchema,
    );
    return data.members;
}

/** 家族キャラクター向けのメンバー呼び方・続柄・表示名を登録または更新する。 */
export async function upsertFamilyMember(
    userId: string,
    payload: {
        display_name: string;
        nickname?: string;
        relationship?: string;
        role?: AuthRole;
    },
): Promise<FamilyMemberProfile> {
    const body: Record<string, string> = {
        display_name: payload.display_name,
    };
    if (payload.nickname && payload.nickname.trim() !== "") {
        body.nickname = payload.nickname.trim();
    }
    if (payload.relationship && payload.relationship.trim() !== "") {
        body.relationship = payload.relationship.trim();
    }
    if (payload.role) {
        body.role = payload.role;
    }
    const data = await requestAuthJson(
        `/api/v1/admin/family-memory/members/${encodeURIComponent(userId)}`,
        { method: "PUT", body },
        familyMemberSingleResponseSchema,
    );
    return data.member;
}
