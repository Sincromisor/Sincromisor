/**
 * 家族メンバー（第3層 `family_members`）の管理者向け一覧・登録更新・削除操作を提供する。
 * 書き込み操作はすべてリポジトリのトランザクション境界内で実行し、メンバー削除時の
 * 配下メンバー記憶・FTS5 索引の除去を原子的に完了させる。
 */
import { AdminHttpError } from "./adminAudit.js";
import { type AdminFamilyMember, toMemberDto } from "./adminDto.js";
import type { ListMembersQuery, UpsertMemberPayload } from "./adminSchemas.js";
import type { FamilyMemoryRepository } from "./repository.js";

/** 登録済み家族メンバー一覧を件数上限とオフセット付きで取得する。 */
export async function listAdminMembers(
	repository: FamilyMemoryRepository,
	query: ListMembersQuery,
): Promise<{
	members: AdminFamilyMember[];
	total: number;
	limit: number;
	offset: number;
}> {
	const members = (await repository.listMembers()).map(toMemberDto);
	return {
		members: members.slice(query.offset, query.offset + query.limit),
		total: members.length,
		limit: query.limit,
		offset: query.offset,
	};
}

/** 家族メンバーを登録または更新し、新規作成かどうかを併せて返す。 */
export async function upsertAdminMember(
	repository: FamilyMemoryRepository,
	userId: string,
	input: UpsertMemberPayload,
): Promise<{ member: AdminFamilyMember; created: boolean }> {
	return repository.withTransaction(async (tx) => {
		const existed = (await tx.getMember(userId)) !== undefined;
		const saved = await tx.upsertMember({
			userId,
			displayName: input.display_name,
			nickname: input.nickname,
			relationship: input.relationship,
			role: input.role,
		});
		return { member: toMemberDto(saved), created: !existed };
	});
}

/** 家族メンバー登録と配下のメンバー記憶・FTS5 索引を同一トランザクションで削除する。 */
export async function deleteAdminMember(
	repository: FamilyMemoryRepository,
	userId: string,
): Promise<{ user_id: string }> {
	return repository.withTransaction(async (tx) => {
		const deleted = await tx.deleteMember(userId);
		if (!deleted) {
			throw new AdminHttpError(
				404,
				"member_not_found",
				"Family member not found",
				"member_profile",
			);
		}
		return { user_id: userId };
	});
}
