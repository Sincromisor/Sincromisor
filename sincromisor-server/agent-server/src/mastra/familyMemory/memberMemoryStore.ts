/**
 * 第3層 `family_member_memories` テーブルの CRUD 操作を提供する。
 * 作成・更新・論理削除のすべてで `family_memory_fts` を同期する。
 */
import { randomUUID } from "node:crypto";
import {
	assertNonEmptyText,
	assertValidImportance,
	normalizeQueryLimit,
} from "./constraints.js";
import { deleteFtsEntry, type SqlExecutor, upsertFtsEntry } from "./fts.js";
import { mapMemberMemoryRow } from "./rowMappers.js";
import type {
	CreateMemberMemoryInput,
	FamilyMemberMemory,
	UpdateMemberMemoryInput,
} from "./types.js";

/** メンバー個別記憶の CRUD 境界。 */
export type MemberMemoryStore = {
	createMemberMemory: (
		input: CreateMemberMemoryInput,
	) => Promise<FamilyMemberMemory>;
	getMemberMemory: (id: string) => Promise<FamilyMemberMemory | undefined>;
	listMemberMemories: (
		userId: string,
		limit?: number,
		category?: string,
	) => Promise<FamilyMemberMemory[]>;
	listAllMemberMemories: (
		limit?: number,
		category?: string,
	) => Promise<FamilyMemberMemory[]>;
	updateMemberMemory: (
		id: string,
		patch: UpdateMemberMemoryInput,
	) => Promise<FamilyMemberMemory | undefined>;
	deleteMemberMemory: (id: string) => Promise<boolean>;
};

/** 指定した SQL 実行境界に紐づくメンバー記憶ストアを生成する。 */
export function createMemberMemoryStore(
	executor: SqlExecutor,
	nowIso: () => string,
): MemberMemoryStore {
	const getMemberMemory = async (
		id: string,
	): Promise<FamilyMemberMemory | undefined> => {
		const result = await executor.execute({
			sql: `SELECT id, user_id, category, content, importance, source_session_id, created_at, updated_at, deleted_at
			      FROM family_member_memories
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [id],
		});
		const row = result.rows[0];
		return row ? mapMemberMemoryRow(row) : undefined;
	};

	const createMemberMemory = async (
		input: CreateMemberMemoryInput,
	): Promise<FamilyMemberMemory> => {
		const id = input.id ?? randomUUID();
		const userId = assertNonEmptyText(input.userId, "userId");
		const category = assertNonEmptyText(input.category, "category");
		const content = assertNonEmptyText(input.content, "content");
		const importance = assertValidImportance(input.importance);
		const timestamp = nowIso();
		await executor.execute({
			sql: `INSERT INTO family_member_memories
			      (id, user_id, category, content, importance, source_session_id, created_at, updated_at, deleted_at)
			      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
			args: [
				id,
				userId,
				category,
				content,
				importance,
				input.sourceSessionId ?? null,
				timestamp,
				timestamp,
			],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "member",
			userId,
			content,
			keywords: category,
		});
		const created = await getMemberMemory(id);
		if (!created) {
			throw new Error("Failed to read back created member memory");
		}
		return created;
	};

	const listMemberMemories = async (
		userId: string,
		limit?: number,
		category?: string,
	): Promise<FamilyMemberMemory[]> => {
		const safeLimit = normalizeQueryLimit(limit);
		const result = await executor.execute({
			sql: `SELECT id, user_id, category, content, importance, source_session_id, created_at, updated_at, deleted_at
			      FROM family_member_memories
			      WHERE user_id = ? AND deleted_at IS NULL ${category === undefined ? "" : "AND category = ?"}
			      ORDER BY importance DESC, updated_at DESC, id ASC
			      LIMIT ?`,
			args:
				category === undefined
					? [userId, safeLimit]
					: [userId, category, safeLimit],
		});
		return result.rows.map(mapMemberMemoryRow);
	};

	const listAllMemberMemories = async (
		limit?: number,
		category?: string,
	): Promise<FamilyMemberMemory[]> => {
		const safeLimit = normalizeQueryLimit(limit);
		const result = await executor.execute({
			sql: `SELECT id, user_id, category, content, importance, source_session_id, created_at, updated_at, deleted_at
			      FROM family_member_memories
			      WHERE deleted_at IS NULL ${category === undefined ? "" : "AND category = ?"}
			      ORDER BY importance DESC, updated_at DESC, id ASC
			      LIMIT ?`,
			args: category === undefined ? [safeLimit] : [category, safeLimit],
		});
		return result.rows.map(mapMemberMemoryRow);
	};

	const updateMemberMemory = async (
		id: string,
		patch: UpdateMemberMemoryInput,
	): Promise<FamilyMemberMemory | undefined> => {
		const existing = await getMemberMemory(id);
		if (!existing) return undefined;
		const category =
			patch.category !== undefined
				? assertNonEmptyText(patch.category, "category")
				: existing.category;
		const content =
			patch.content !== undefined
				? assertNonEmptyText(patch.content, "content")
				: existing.content;
		const importance =
			patch.importance !== undefined
				? assertValidImportance(patch.importance)
				: existing.importance;
		const timestamp = nowIso();
		await executor.execute({
			sql: `UPDATE family_member_memories
			      SET category = ?, content = ?, importance = ?, updated_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [category, content, importance, timestamp, id],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "member",
			userId: existing.userId,
			content,
			keywords: category,
		});
		return getMemberMemory(id);
	};

	const deleteMemberMemory = async (id: string): Promise<boolean> => {
		const timestamp = nowIso();
		const result = await executor.execute({
			sql: `UPDATE family_member_memories
			      SET deleted_at = ?, updated_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [timestamp, timestamp, id],
		});
		if (result.rowsAffected > 0) {
			await deleteFtsEntry(executor, "member", id);
			return true;
		}
		return false;
	};

	return {
		createMemberMemory,
		getMemberMemory,
		listMemberMemories,
		listAllMemberMemories,
		updateMemberMemory,
		deleteMemberMemory,
	};
}
