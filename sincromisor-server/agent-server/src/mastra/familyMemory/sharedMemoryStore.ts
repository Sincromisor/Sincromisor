/**
 * 第2層 `family_shared_memories` テーブルの CRUD 操作を提供する。
 * 作成・更新・論理削除のすべてで `family_memory_fts` を同期する。
 */
import { randomUUID } from "node:crypto";
import {
	assertNonEmptyText,
	assertValidImportance,
	normalizeQueryLimit,
} from "./constraints.js";
import { deleteFtsEntry, type SqlExecutor, upsertFtsEntry } from "./fts.js";
import { mapSharedMemoryRow } from "./rowMappers.js";
import type {
	CreateSharedMemoryInput,
	FamilySharedMemory,
	UpdateSharedMemoryInput,
} from "./types.js";

/** 家族共有記憶の CRUD 境界。 */
export type SharedMemoryStore = {
	createSharedMemory: (
		input: CreateSharedMemoryInput,
	) => Promise<FamilySharedMemory>;
	getSharedMemory: (id: string) => Promise<FamilySharedMemory | undefined>;
	listSharedMemories: (
		limit?: number,
		category?: string,
	) => Promise<FamilySharedMemory[]>;
	updateSharedMemory: (
		id: string,
		patch: UpdateSharedMemoryInput,
	) => Promise<FamilySharedMemory | undefined>;
	deleteSharedMemory: (id: string) => Promise<boolean>;
};

/** 指定した SQL 実行境界に紐づく家族共有記憶ストアを生成する。 */
export function createSharedMemoryStore(
	executor: SqlExecutor,
	nowIso: () => string,
): SharedMemoryStore {
	const getSharedMemory = async (
		id: string,
	): Promise<FamilySharedMemory | undefined> => {
		const result = await executor.execute({
			sql: `SELECT id, category, content, importance, source_session_id, created_at, updated_at, deleted_at
			      FROM family_shared_memories
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [id],
		});
		const row = result.rows[0];
		return row ? mapSharedMemoryRow(row) : undefined;
	};

	const createSharedMemory = async (
		input: CreateSharedMemoryInput,
	): Promise<FamilySharedMemory> => {
		const id = input.id ?? randomUUID();
		const category = assertNonEmptyText(input.category, "category");
		const content = assertNonEmptyText(input.content, "content");
		const importance = assertValidImportance(input.importance);
		const timestamp = nowIso();
		await executor.execute({
			sql: `INSERT INTO family_shared_memories
			      (id, category, content, importance, source_session_id, created_at, updated_at, deleted_at)
			      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
			args: [
				id,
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
			sourceType: "shared",
			content,
			keywords: category,
		});
		const created = await getSharedMemory(id);
		if (!created) {
			throw new Error("Failed to read back created shared memory");
		}
		return created;
	};

	const listSharedMemories = async (
		limit?: number,
		category?: string,
	): Promise<FamilySharedMemory[]> => {
		const safeLimit = normalizeQueryLimit(limit);
		const result = await executor.execute({
			sql: `SELECT id, category, content, importance, source_session_id, created_at, updated_at, deleted_at
			      FROM family_shared_memories
			      WHERE deleted_at IS NULL ${category === undefined ? "" : "AND category = ?"}
			      ORDER BY importance DESC, updated_at DESC, id ASC
			      LIMIT ?`,
			args: category === undefined ? [safeLimit] : [category, safeLimit],
		});
		return result.rows.map(mapSharedMemoryRow);
	};

	const updateSharedMemory = async (
		id: string,
		patch: UpdateSharedMemoryInput,
	): Promise<FamilySharedMemory | undefined> => {
		const existing = await getSharedMemory(id);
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
			sql: `UPDATE family_shared_memories
			      SET category = ?, content = ?, importance = ?, updated_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [category, content, importance, timestamp, id],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "shared",
			content,
			keywords: category,
		});
		return getSharedMemory(id);
	};

	const deleteSharedMemory = async (id: string): Promise<boolean> => {
		const timestamp = nowIso();
		const result = await executor.execute({
			sql: `UPDATE family_shared_memories
			      SET deleted_at = ?, updated_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [timestamp, timestamp, id],
		});
		if (result.rowsAffected > 0) {
			await deleteFtsEntry(executor, "shared", id);
			return true;
		}
		return false;
	};

	return {
		createSharedMemory,
		getSharedMemory,
		listSharedMemories,
		updateSharedMemory,
		deleteSharedMemory,
	};
}
