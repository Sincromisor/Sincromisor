/**
 * 第3層 `family_members` テーブルの CRUD 操作を提供する。
 *
 * メンバーの削除時は外部キーのカスケード削除に合わせて、配下 `family_member_memories` の
 * FTS5 索引も同じトランザクション内で確実に除去する。
 */
import { assertNonEmptyText } from "./constraints.js";
import { deleteFtsEntry, type SqlExecutor } from "./fts.js";
import { mapMemberRow } from "./rowMappers.js";
import type { FamilyMember, UpsertFamilyMemberInput } from "./types.js";

const MEMBER_ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;

/** `family_members` テーブルへ操作を行う最小ストア。 */
export type FamilyMemberStore = {
	upsertMember: (input: UpsertFamilyMemberInput) => Promise<FamilyMember>;
	getMember: (userId: string) => Promise<FamilyMember | undefined>;
	listMembers: () => Promise<FamilyMember[]>;
	deleteMember: (userId: string) => Promise<boolean>;
};

/** 指定した SQL 実行境界（クライアントまたはトランザクション）に紐づくメンバーストアを生成する。 */
export function createMemberStore(
	executor: SqlExecutor,
	nowIso: () => string,
): FamilyMemberStore {
	const getMember = async (
		userId: string,
	): Promise<FamilyMember | undefined> => {
		const result = await executor.execute({
			sql: `SELECT user_id, display_name, nickname, relationship, role, created_at, updated_at
			      FROM family_members WHERE user_id = ?`,
			args: [userId],
		});
		const row = result.rows[0];
		return row ? mapMemberRow(row) : undefined;
	};

	const upsertMember = async (
		input: UpsertFamilyMemberInput,
	): Promise<FamilyMember> => {
		const userId = input.userId.trim();
		if (!MEMBER_ID_PATTERN.test(userId)) {
			throw new RangeError("Invalid family member userId format");
		}
		const displayName = assertNonEmptyText(input.displayName, "displayName");
		const nickname = input.nickname?.trim() || undefined;
		const relationship = input.relationship?.trim() || undefined;
		const role = input.role ?? (await getMember(userId))?.role ?? "member";
		const timestamp = nowIso();
		await executor.execute({
			sql: `INSERT INTO family_members
			      (user_id, display_name, nickname, relationship, role, created_at, updated_at)
			      VALUES (?, ?, ?, ?, ?, ?, ?)
			      ON CONFLICT(user_id) DO UPDATE SET
			        display_name = excluded.display_name,
			        nickname = excluded.nickname,
			        relationship = excluded.relationship,
			        role = excluded.role,
			        updated_at = excluded.updated_at`,
			args: [
				userId,
				displayName,
				nickname ?? null,
				relationship ?? null,
				role,
				timestamp,
				timestamp,
			],
		});
		const saved = await getMember(userId);
		if (!saved) {
			throw new Error("Failed to read back upserted family member");
		}
		return saved;
	};

	const listMembers = async (): Promise<FamilyMember[]> => {
		const result = await executor.execute({
			sql: `SELECT user_id, display_name, nickname, relationship, role, created_at, updated_at
			      FROM family_members
			      ORDER BY created_at ASC, user_id ASC`,
		});
		return result.rows.map(mapMemberRow);
	};

	const deleteMember = async (userId: string): Promise<boolean> => {
		const memberMemories = await executor.execute({
			sql: `SELECT id FROM family_member_memories WHERE user_id = ?`,
			args: [userId],
		});
		for (const row of memberMemories.rows) {
			if (typeof row.id === "string") {
				await deleteFtsEntry(executor, "member", row.id);
			}
		}
		const deleted = await executor.execute({
			sql: `DELETE FROM family_members WHERE user_id = ?`,
			args: [userId],
		});
		return deleted.rowsAffected > 0;
	};

	return { upsertMember, getMember, listMembers, deleteMember };
}
