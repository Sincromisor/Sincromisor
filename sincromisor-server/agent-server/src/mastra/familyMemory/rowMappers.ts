/**
 * LibSQL の `Row` オブジェクトをアプリ内の型付きレコードへ変換する境界マッパー。
 *
 * SQLite が返す `null` はここで `undefined` へ統一し、型アサーションを使わず実行時に検証する。
 */
import type { Row } from "@libsql/client";
import {
	CONSOLIDATION_QUEUE_STATUSES,
	type ConsolidationQueueStatus,
	FAMILY_MEMBER_ROLES,
	type FamilyConsolidationQueueItem,
	type FamilyEpisode,
	type FamilyMember,
	type FamilyMemberMemory,
	type FamilyMemberRole,
	type FamilyMemoryFtsHit,
	type FamilySelfNote,
	type FamilySharedMemory,
	FTS_SOURCE_TYPES,
	type FtsSourceType,
} from "./types.js";

function readString(row: Row, column: string): string {
	const value = row[column];
	if (typeof value !== "string") {
		throw new Error(`Expected string column "${column}" in family memory row`);
	}
	return value;
}

function readOptionalString(row: Row, column: string): string | undefined {
	const value = row[column];
	if (value === null || value === undefined) return undefined;
	if (typeof value !== "string") {
		throw new Error(
			`Expected optional string column "${column}" in family memory row`,
		);
	}
	return value;
}

function readNumber(row: Row, column: string): number {
	const value = row[column];
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "bigint") return Number(value);
	throw new Error(`Expected numeric column "${column}" in family memory row`);
}

function readRole(row: Row, column: string): FamilyMemberRole {
	const value = readString(row, column);
	for (const candidate of FAMILY_MEMBER_ROLES) {
		if (candidate === value) return candidate;
	}
	throw new Error(`Unexpected family member role in column "${column}"`);
}

function readFtsSourceType(row: Row, column: string): FtsSourceType {
	const value = readString(row, column);
	for (const candidate of FTS_SOURCE_TYPES) {
		if (candidate === value) return candidate;
	}
	throw new Error(`Unexpected FTS source type in column "${column}"`);
}

function readQueueStatus(row: Row, column: string): ConsolidationQueueStatus {
	const value = readString(row, column);
	for (const candidate of CONSOLIDATION_QUEUE_STATUSES) {
		if (candidate === value) return candidate;
	}
	throw new Error(`Unexpected consolidation queue status in column "${column}"`);
}

/** `family_members` の 1 行を `FamilyMember` へ変換する。 */
export function mapMemberRow(row: Row): FamilyMember {
	const nickname = readOptionalString(row, "nickname");
	const relationship = readOptionalString(row, "relationship");
	return {
		userId: readString(row, "user_id"),
		displayName: readString(row, "display_name"),
		...(nickname !== undefined ? { nickname } : {}),
		...(relationship !== undefined ? { relationship } : {}),
		role: readRole(row, "role"),
		createdAt: readString(row, "created_at"),
		updatedAt: readString(row, "updated_at"),
	};
}

/** `family_shared_memories` の 1 行を `FamilySharedMemory` へ変換する。 */
export function mapSharedMemoryRow(row: Row): FamilySharedMemory {
	const sourceSessionId = readOptionalString(row, "source_session_id");
	const deletedAt = readOptionalString(row, "deleted_at");
	return {
		id: readString(row, "id"),
		category: readString(row, "category"),
		content: readString(row, "content"),
		importance: readNumber(row, "importance"),
		...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
		createdAt: readString(row, "created_at"),
		updatedAt: readString(row, "updated_at"),
		...(deletedAt !== undefined ? { deletedAt } : {}),
	};
}

/** `family_member_memories` の 1 行を `FamilyMemberMemory` へ変換する。 */
export function mapMemberMemoryRow(row: Row): FamilyMemberMemory {
	const sourceSessionId = readOptionalString(row, "source_session_id");
	const deletedAt = readOptionalString(row, "deleted_at");
	return {
		id: readString(row, "id"),
		userId: readString(row, "user_id"),
		category: readString(row, "category"),
		content: readString(row, "content"),
		importance: readNumber(row, "importance"),
		...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
		createdAt: readString(row, "created_at"),
		updatedAt: readString(row, "updated_at"),
		...(deletedAt !== undefined ? { deletedAt } : {}),
	};
}

/** `family_episodes` の 1 行を `FamilyEpisode` へ変換する。 */
export function mapEpisodeRow(row: Row): FamilyEpisode {
	const deletedAt = readOptionalString(row, "deleted_at");
	return {
		id: readString(row, "id"),
		sessionId: readString(row, "session_id"),
		speakerUserId: readString(row, "speaker_user_id"),
		occurredAt: readString(row, "occurred_at"),
		summary: readString(row, "summary"),
		keywords: readString(row, "keywords"),
		createdAt: readString(row, "created_at"),
		...(deletedAt !== undefined ? { deletedAt } : {}),
	};
}

/** `family_self_notes` の 1 行を `FamilySelfNote` へ変換する。 */
export function mapSelfNoteRow(row: Row): FamilySelfNote {
	const deletedAt = readOptionalString(row, "deleted_at");
	return {
		id: readString(row, "id"),
		content: readString(row, "content"),
		importance: readNumber(row, "importance"),
		createdAt: readString(row, "created_at"),
		updatedAt: readString(row, "updated_at"),
		...(deletedAt !== undefined ? { deletedAt } : {}),
	};
}

/** `family_memory_fts` の検索結果 1 行を `FamilyMemoryFtsHit` へ変換する。 */
export function mapFtsHitRow(row: Row): FamilyMemoryFtsHit {
	const rawUserId = readOptionalString(row, "user_id");
	return {
		recordId: readString(row, "record_id"),
		sourceType: readFtsSourceType(row, "source_type"),
		...(rawUserId !== undefined && rawUserId.length > 0
			? { userId: rawUserId }
			: {}),
		rank: readNumber(row, "rank"),
	};
}

/** `family_consolidation_queue` の 1 行を `FamilyConsolidationQueueItem` へ変換する。 */
export function mapQueueRow(row: Row): FamilyConsolidationQueueItem {
	const processedAt = readOptionalString(row, "processed_at");
	return {
		id: readString(row, "id"),
		sessionId: readString(row, "session_id"),
		userId: readString(row, "user_id"),
		userText: readString(row, "user_text"),
		assistantText: readString(row, "assistant_text"),
		committedAt: readString(row, "committed_at"),
		status: readQueueStatus(row, "status"),
		retryCount: readNumber(row, "retry_count"),
		...(processedAt !== undefined ? { processedAt } : {}),
	};
}
