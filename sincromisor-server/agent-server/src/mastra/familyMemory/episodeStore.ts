/**
 * 第4層 `family_episodes` の CRUD と `family_memory_fts` 横断検索を提供する。
 *
 * 論理削除と同時に FTS5 索引を削除し、エピソード検索では本体側の `deleted_at IS NULL` も
 * 結合条件に含めて論理削除済みレコードの混入を二重に防ぐ。
 */
import { randomUUID } from "node:crypto";
import type { InValue } from "@libsql/client";
import { assertNonEmptyText, normalizeQueryLimit } from "./constraints.js";
import {
	buildFtsMatchQuery,
	deleteFtsEntry,
	type SqlExecutor,
	upsertFtsEntry,
} from "./fts.js";
import { mapEpisodeRow, mapFtsHitRow } from "./rowMappers.js";
import type {
	CreateEpisodeInput,
	FamilyEpisode,
	FamilyMemoryFtsHit,
	SearchFtsOptions,
	UpdateEpisodeInput,
} from "./types.js";

/** エピソード記憶と FTS5 横断検索の操作境界。 */
export type EpisodeStore = {
	createEpisode: (input: CreateEpisodeInput) => Promise<FamilyEpisode>;
	getEpisode: (id: string) => Promise<FamilyEpisode | undefined>;
	listEpisodes: (limit?: number, userId?: string) => Promise<FamilyEpisode[]>;
	updateEpisode: (
		id: string,
		patch: UpdateEpisodeInput,
	) => Promise<FamilyEpisode | undefined>;
	deleteEpisode: (id: string) => Promise<boolean>;
	searchEpisodes: (query: string, limit?: number) => Promise<FamilyEpisode[]>;
	searchFts: (
		query: string,
		options?: SearchFtsOptions,
	) => Promise<FamilyMemoryFtsHit[]>;
};

/** 指定した SQL 実行境界に紐づくエピソード・FTS5 検索ストアを生成する。 */
export function createEpisodeStore(
	executor: SqlExecutor,
	nowIso: () => string,
): EpisodeStore {
	const getEpisode = async (id: string): Promise<FamilyEpisode | undefined> => {
		const result = await executor.execute({
			sql: `SELECT id, session_id, speaker_user_id, occurred_at, summary, keywords, created_at, deleted_at
			      FROM family_episodes
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [id],
		});
		const row = result.rows[0];
		return row ? mapEpisodeRow(row) : undefined;
	};

	const createEpisode = async (
		input: CreateEpisodeInput,
	): Promise<FamilyEpisode> => {
		const id = input.id ?? randomUUID();
		const sessionId = assertNonEmptyText(input.sessionId, "sessionId");
		const speakerUserId = assertNonEmptyText(
			input.speakerUserId,
			"speakerUserId",
		);
		const summary = assertNonEmptyText(input.summary, "summary");
		const keywords = (input.keywords ?? "").trim();
		const timestamp = nowIso();
		const occurredAt = input.occurredAt ?? timestamp;
		await executor.execute({
			sql: `INSERT INTO family_episodes
			      (id, session_id, speaker_user_id, occurred_at, summary, keywords, created_at, deleted_at)
			      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
			args: [
				id,
				sessionId,
				speakerUserId,
				occurredAt,
				summary,
				keywords,
				timestamp,
			],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "episode",
			userId: speakerUserId,
			content: summary,
			keywords,
		});
		const created = await getEpisode(id);
		if (!created) {
			throw new Error("Failed to read back created episode");
		}
		return created;
	};

	const listEpisodes = async (
		limit?: number,
		userId?: string,
	): Promise<FamilyEpisode[]> => {
		const safeLimit = normalizeQueryLimit(limit);
		const result = await executor.execute({
			sql: `SELECT id, session_id, speaker_user_id, occurred_at, summary, keywords, created_at, deleted_at
			      FROM family_episodes
			      WHERE deleted_at IS NULL ${userId === undefined ? "" : "AND speaker_user_id = ?"}
			      ORDER BY occurred_at DESC, id ASC
			      LIMIT ?`,
			args: userId === undefined ? [safeLimit] : [userId, safeLimit],
		});
		return result.rows.map(mapEpisodeRow);
	};

	const updateEpisode = async (
		id: string,
		patch: UpdateEpisodeInput,
	): Promise<FamilyEpisode | undefined> => {
		const existing = await getEpisode(id);
		if (!existing) return undefined;
		const summary =
			patch.summary !== undefined
				? assertNonEmptyText(patch.summary, "summary")
				: existing.summary;
		const keywords =
			patch.keywords !== undefined ? patch.keywords.trim() : existing.keywords;
		const occurredAt = patch.occurredAt ?? existing.occurredAt;
		await executor.execute({
			sql: `UPDATE family_episodes
			      SET summary = ?, keywords = ?, occurred_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [summary, keywords, occurredAt, id],
		});
		await upsertFtsEntry(executor, {
			recordId: id,
			sourceType: "episode",
			userId: existing.speakerUserId,
			content: summary,
			keywords,
		});
		return getEpisode(id);
	};

	const deleteEpisode = async (id: string): Promise<boolean> => {
		const timestamp = nowIso();
		const result = await executor.execute({
			sql: `UPDATE family_episodes
			      SET deleted_at = ?
			      WHERE id = ? AND deleted_at IS NULL`,
			args: [timestamp, id],
		});
		if (result.rowsAffected > 0) {
			await deleteFtsEntry(executor, "episode", id);
			return true;
		}
		return false;
	};

	const searchEpisodes = async (
		query: string,
		limit = 5,
	): Promise<FamilyEpisode[]> => {
		const matchQuery = buildFtsMatchQuery(query);
		if (!matchQuery) return [];
		const safeLimit = normalizeQueryLimit(limit);
		const result = await executor.execute({
			sql: `SELECT e.id, e.session_id, e.speaker_user_id, e.occurred_at, e.summary, e.keywords, e.created_at, e.deleted_at
			      FROM family_memory_fts AS f
			      INNER JOIN family_episodes AS e ON e.id = f.record_id
			      WHERE family_memory_fts MATCH ?
			        AND f.source_type = 'episode'
			        AND e.deleted_at IS NULL
			      ORDER BY bm25(family_memory_fts) ASC, e.occurred_at DESC
			      LIMIT ?`,
			args: [matchQuery, safeLimit],
		});
		return result.rows.map(mapEpisodeRow);
	};

	const searchFts = async (
		query: string,
		options?: SearchFtsOptions,
	): Promise<FamilyMemoryFtsHit[]> => {
		const matchQuery = buildFtsMatchQuery(query);
		if (!matchQuery) return [];
		const safeLimit = normalizeQueryLimit(options?.limit);
		const conditions: string[] = ["family_memory_fts MATCH ?"];
		const args: InValue[] = [matchQuery];
		if (options?.sourceTypes && options.sourceTypes.length > 0) {
			const placeholders = options.sourceTypes.map(() => "?").join(", ");
			conditions.push(`source_type IN (${placeholders})`);
			args.push(...options.sourceTypes);
		}
		if (options?.userId !== undefined) {
			conditions.push("user_id = ?");
			args.push(options.userId);
		}
		if (options?.category !== undefined) {
			// カテゴリはFTS索引の本文から推定せず、本体テーブルの現在値をLIMIT前に照合する。
			conditions.push(`(
				(source_type = 'shared' AND EXISTS (
					SELECT 1 FROM family_shared_memories AS m
					WHERE m.id = family_memory_fts.record_id AND m.deleted_at IS NULL AND m.category = ?
				)) OR (source_type = 'member' AND EXISTS (
					SELECT 1 FROM family_member_memories AS m
					WHERE m.id = family_memory_fts.record_id AND m.deleted_at IS NULL AND m.category = ?
				))
			)`);
			args.push(options.category, options.category);
		}
		args.push(safeLimit);
		const result = await executor.execute({
			sql: `SELECT record_id, source_type, user_id, bm25(family_memory_fts) AS rank
			      FROM family_memory_fts
			      WHERE ${conditions.join(" AND ")}
			      ORDER BY rank ASC
			      LIMIT ?`,
			args,
		});
		return result.rows.map(mapFtsHitRow);
	};

	return {
		createEpisode,
		getEpisode,
		listEpisodes,
		updateEpisode,
		deleteEpisode,
		searchEpisodes,
		searchFts,
	};
}
