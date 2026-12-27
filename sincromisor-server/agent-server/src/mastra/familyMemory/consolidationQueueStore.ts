/**
 * 確定済み発話ペアを追跡する `family_consolidation_queue` テーブルの操作を提供する。
 *
 * 同期パスは正常確定または投機コミット完了時のみ `enqueueConsolidation` を呼び、
 * 状態遷移（`processing` / `done` / `skipped` / `failed`）は非同期統合ワーカーが使用する。
 */
import { randomUUID } from "node:crypto";
import type { InValue } from "@libsql/client";
import { assertNonEmptyText, normalizeQueryLimit } from "./constraints.js";
import type { SqlExecutor } from "./fts.js";
import { mapQueueRow } from "./rowMappers.js";
import type {
	ConsolidationQueueStatus,
	EnqueueConsolidationInput,
	FamilyConsolidationQueueItem,
} from "./types.js";

/** 非同期記憶統合キューの操作境界。 */
export type ConsolidationQueueStore = {
	enqueueConsolidation: (
		input: EnqueueConsolidationInput,
	) => Promise<FamilyConsolidationQueueItem>;
	listConsolidationQueue: (options?: {
		status?: ConsolidationQueueStatus;
		sessionId?: string;
		limit?: number;
	}) => Promise<FamilyConsolidationQueueItem[]>;
	updateConsolidationStatus: (
		id: string,
		status: ConsolidationQueueStatus,
		options?: { incrementRetry?: boolean },
	) => Promise<boolean>;
};

/** 指定した SQL 実行境界に紐づく非同期統合キューストアを生成する。 */
export function createConsolidationQueueStore(
	executor: SqlExecutor,
	nowIso: () => string,
): ConsolidationQueueStore {
	const enqueueConsolidation = async (
		input: EnqueueConsolidationInput,
	): Promise<FamilyConsolidationQueueItem> => {
		const id = input.id ?? randomUUID();
		const sessionId = assertNonEmptyText(input.sessionId, "sessionId");
		const userId = assertNonEmptyText(input.userId, "userId");
		const userText = assertNonEmptyText(input.userText, "userText");
		const assistantText = assertNonEmptyText(
			input.assistantText,
			"assistantText",
		);
		const committedAt = input.committedAt ?? nowIso();
		await executor.execute({
			sql: `INSERT INTO family_consolidation_queue
			      (id, session_id, user_id, user_text, assistant_text, committed_at, status, retry_count, processed_at)
			      VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL)`,
			args: [id, sessionId, userId, userText, assistantText, committedAt],
		});
		const result = await executor.execute({
			sql: `SELECT id, session_id, user_id, user_text, assistant_text, committed_at, status, retry_count, processed_at
			      FROM family_consolidation_queue WHERE id = ?`,
			args: [id],
		});
		const row = result.rows[0];
		if (!row) {
			throw new Error("Failed to read back enqueued consolidation item");
		}
		return mapQueueRow(row);
	};

	const listConsolidationQueue = async (options?: {
		status?: ConsolidationQueueStatus;
		sessionId?: string;
		limit?: number;
	}): Promise<FamilyConsolidationQueueItem[]> => {
		const safeLimit = normalizeQueryLimit(options?.limit);
		const conditions: string[] = [];
		const args: InValue[] = [];
		if (options?.status !== undefined) {
			conditions.push("status = ?");
			args.push(options.status);
		}
		if (options?.sessionId !== undefined) {
			conditions.push("session_id = ?");
			args.push(options.sessionId);
		}
		const where =
			conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
		args.push(safeLimit);
		const result = await executor.execute({
			sql: `SELECT id, session_id, user_id, user_text, assistant_text, committed_at, status, retry_count, processed_at
			      FROM family_consolidation_queue
			      ${where}
			      ORDER BY committed_at ASC, id ASC
			      LIMIT ?`,
			args,
		});
		return result.rows.map(mapQueueRow);
	};

	const updateConsolidationStatus = async (
		id: string,
		status: ConsolidationQueueStatus,
		options?: { incrementRetry?: boolean },
	): Promise<boolean> => {
		const terminal =
			status === "done" || status === "skipped" || status === "failed";
		const processedAt = terminal ? nowIso() : null;
		const retryDelta = options?.incrementRetry ? 1 : 0;
		const result = await executor.execute({
			sql: `UPDATE family_consolidation_queue
			      SET status = ?,
			          retry_count = retry_count + ?,
			          processed_at = ?
			      WHERE id = ?`,
			args: [status, retryDelta, processedAt, id],
		});
		return result.rowsAffected > 0;
	};

	return {
		enqueueConsolidation,
		listConsolidationQueue,
		updateConsolidationStatus,
	};
}
