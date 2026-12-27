/**
 * 第4層 `family_self_notes`（自己成長メモ）の CRUD 操作を提供する。
 * 作成・更新・論理削除のすべてで `family_memory_fts` を同期する。
 */
import { randomUUID } from "node:crypto";
import {
	assertNonEmptyText,
	assertValidImportance,
	normalizeQueryLimit,
} from "./constraints.js";
import { deleteFtsEntry, type SqlExecutor, upsertFtsEntry } from "./fts.js";
import { mapSelfNoteRow } from "./rowMappers.js";
import type {
	CreateSelfNoteInput,
	FamilySelfNote,
	UpdateSelfNoteInput,
} from "./types.js";

/** 自己成長メモの CRUD 境界。 */
export type SelfNoteStore = {
	createSelfNote: (input: CreateSelfNoteInput) => Promise<FamilySelfNote>;
	getSelfNote: (id: string) => Promise<FamilySelfNote | undefined>;
	listSelfNotes: (limit?: number) => Promise<FamilySelfNote[]>;
	updateSelfNote: (
		id: string,
		patch: UpdateSelfNoteInput,
	) => Promise<FamilySelfNote | undefined>;
	deleteSelfNote: (id: string) => Promise<boolean>;
};

/** 指定した SQL 実行境界に紐づく自己成長メモストアを生成する。 */
export function createSelfNoteStore(
	executor: SqlExecutor,
	nowIso: () => string,
): SelfNoteStore {
	const getSelfNote = async (
		id: string,
	): Promise<FamilySelfNote | undefined> => {
		const result = await executor.execute({
			sql: `SELECT id, content, importance, created_at, updated_at, deleted_at
			      FROM family_self_notes
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [id],
		});
		const row = result.rows[0];
		return row ? mapSelfNoteRow(row) : undefined;
	};

	const createSelfNote = async (
		input: CreateSelfNoteInput,
	): Promise<FamilySelfNote> => {
		const id = input.id ?? randomUUID();
		const content = assertNonEmptyText(input.content, "content");
		const importance = assertValidImportance(input.importance);
		const timestamp = nowIso();
		await executor.execute({
			sql: `INSERT INTO family_self_notes
			      (id, content, importance, created_at, updated_at, deleted_at)
			      VALUES (?, ?, ?, ?, ?, NULL)`,
			args: [id, content, importance, timestamp, timestamp],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "self_note",
			content,
		});
		const created = await getSelfNote(id);
		if (!created) {
			throw new Error("Failed to read back created self note");
		}
		return created;
	};

	const listSelfNotes = async (limit?: number): Promise<FamilySelfNote[]> => {
		const safeLimit = normalizeQueryLimit(limit);
		const result = await executor.execute({
			sql: `SELECT id, content, importance, created_at, updated_at, deleted_at
			      FROM family_self_notes
			      WHERE deleted_at IS NULL
			      ORDER BY importance DESC, updated_at DESC, id ASC
			      LIMIT ?`,
			args: [safeLimit],
		});
		return result.rows.map(mapSelfNoteRow);
	};

	const updateSelfNote = async (
		id: string,
		patch: UpdateSelfNoteInput,
	): Promise<FamilySelfNote | undefined> => {
		const existing = await getSelfNote(id);
		if (!existing) return undefined;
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
			sql: `UPDATE family_self_notes
			      SET content = ?, importance = ?, updated_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [content, importance, timestamp, id],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "self_note",
			content,
		});
		return getSelfNote(id);
	};

	const deleteSelfNote = async (id: string): Promise<boolean> => {
		const timestamp = nowIso();
		const result = await executor.execute({
			sql: `UPDATE family_self_notes
			      SET deleted_at = ?, updated_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [timestamp, timestamp, id],
		});
		if (result.rowsAffected > 0) {
			await deleteFtsEntry(executor, "self_note", id);
			return true;
		}
		return false;
	};

	return {
		createSelfNote,
		getSelfNote,
		listSelfNotes,
		updateSelfNote,
		deleteSelfNote,
	};
}
