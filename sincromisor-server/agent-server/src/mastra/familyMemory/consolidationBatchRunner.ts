/**
 * 記憶統合ワーカーが1バッチ分の未処理キューを処理する実行・エラー遷移ロジックを提供する。
 *
 * `family_consolidation_queue` から `pending` 行を `processing` として確保し、
 * 会話用 LLM 共用時は会話ストリームの静止を待ち、LLM パッチ生成・スキーマ検証・トランザクション反映を行う。
 * 失敗種別に応じて `pending` 差し戻し（リトライ上限管理）・`skipped`・`failed` へ安全に遷移し、
 * 本文・秘密情報を含まない構造化ログ `family_memory_consolidate` を出力する。
 */
import type { PinoLogger } from "@mastra/loggers";
import { failureFields } from "../failureDiagnostics.js";
import {
	applyConsolidationPatch,
	ConsolidationApplyError,
} from "./consolidationApplier.js";
import {
	type ConsolidationLlmClient,
	ConsolidationLlmError,
} from "./consolidationLlmClient.js";
import {
	buildConsolidationMessages,
	type ConsolidationExistingContext,
} from "./consolidationPrompt.js";
import {
	ConsolidationParseError,
	parseConsolidationPatch,
} from "./consolidationSchema.js";
import type { FamilyMemoryRepository } from "./repository.js";
import type { FamilyConsolidationQueueItem } from "./types.js";

const MAX_BATCHES_PER_CYCLE = 10 as const;
const CONTEXT_SHARED_LIMIT = 20 as const;
const CONTEXT_MEMBER_MEMORY_LIMIT = 15 as const;
const CONTEXT_EPISODE_LIMIT = 10 as const;
const CONTEXT_SELF_NOTE_LIMIT = 10 as const;

/** 会話ストリームの進行状態を観測する最小境界。`streamMemory.ts` が実装する。 */
export type StreamActivityMonitor = {
	getActiveStreamCount: () => number;
	waitForIdleStreams: (signal?: AbortSignal) => Promise<void>;
};

/** 記憶統合ワーカーが使用する最小ロガー境界。 */
export type ConsolidationLogger = Pick<PinoLogger, "info" | "warn" | "error">;

/** 1回の統合サイクル実行結果。 */
export type ConsolidationRunOutcome =
	"noop" | "success" | "skipped" | "failed" | "cancelled";

/** 記憶統合サイクルの集計結果。本文・秘密情報を含まない。 */
export type ConsolidationRunResult = {
	outcome: ConsolidationRunOutcome;
	processedCount: number;
	added: number;
	updated: number;
	deleted: number;
	reason?: string;
};

/** 1サイクル内のバッチ実行に必要な依存設定。 */
export type BatchRunnerConfig = {
	repository: FamilyMemoryRepository;
	llmClient: ConsolidationLlmClient;
	usesDedicatedLlm: boolean;
	streamActivity?: StreamActivityMonitor;
	batchSize: number;
	maxQueueRetries: number;
	logger?: ConsolidationLogger;
};

/** 件数ゼロの `ConsolidationRunResult` を生成する。 */
export function emptyConsolidationResult(
	outcome: ConsolidationRunOutcome,
	processedCount = 0,
	reason?: string,
): ConsolidationRunResult {
	return { outcome, processedCount, added: 0, updated: 0, deleted: 0, reason };
}

function isAbortLike(error: unknown, signal: AbortSignal): boolean {
	if (signal.aborted) return true;
	if (error instanceof ConsolidationLlmError && error.reason === "cancelled") {
		return true;
	}
	return error instanceof Error && error.name === "AbortError";
}

async function waitUntilStreamsIdle(
	streamActivity: StreamActivityMonitor | undefined,
	signal: AbortSignal,
): Promise<void> {
	if (!streamActivity) return;
	while (streamActivity.getActiveStreamCount() > 0) {
		await streamActivity.waitForIdleStreams(signal);
	}
}

async function loadExistingContext(
	repository: FamilyMemoryRepository,
	queueItems: readonly FamilyConsolidationQueueItem[],
): Promise<ConsolidationExistingContext> {
	const speakerIds = [...new Set(queueItems.map((item) => item.userId))];
	const [members, sharedMemories, selfNotes, episodes, ...memberMemoryGroups] =
		await Promise.all([
			repository.listMembers(),
			repository.listSharedMemories(CONTEXT_SHARED_LIMIT),
			repository.listSelfNotes(CONTEXT_SELF_NOTE_LIMIT),
			repository.listEpisodes(CONTEXT_EPISODE_LIMIT),
			...speakerIds.map((userId) =>
				repository.listMemberMemories(userId, CONTEXT_MEMBER_MEMORY_LIMIT),
			),
		]);
	return {
		members,
		sharedMemories,
		memberMemories: memberMemoryGroups.flat(),
		episodes,
		selfNotes,
	};
}

async function handleCancelledBatch(
	config: BatchRunnerConfig,
	queueItems: readonly FamilyConsolidationQueueItem[],
	durationMs: number,
): Promise<ConsolidationRunResult> {
	await config.repository
		.withTransaction(async (tx) => {
			for (const item of queueItems) {
				await tx.updateConsolidationStatus(item.id, "pending");
			}
		})
		.catch(() => {
			// 終了シーケンスで DB が先に閉じられた場合は次回起動時の processing 復旧へ委ねる。
		});
	config.logger?.info("Family memory consolidation cancelled", {
		event: "family_memory_consolidate",
		outcome: "cancelled",
		reason: "cancelled",
		processed_count: queueItems.length,
		uses_dedicated_llm: config.usesDedicatedLlm,
		duration_ms: durationMs,
	});
	return emptyConsolidationResult("cancelled", queueItems.length, "cancelled");
}

async function handleSkippedBatch(
	config: BatchRunnerConfig,
	queueItems: readonly FamilyConsolidationQueueItem[],
	reason: string,
	durationMs: number,
): Promise<ConsolidationRunResult> {
	await config.repository.withTransaction(async (tx) => {
		for (const item of queueItems) {
			await tx.updateConsolidationStatus(item.id, "skipped", {
				incrementRetry: true,
			});
		}
	});
	config.logger?.warn("Family memory consolidation skipped", {
		event: "family_memory_consolidate",
		outcome: "skipped",
		reason,
		processed_count: queueItems.length,
		uses_dedicated_llm: config.usesDedicatedLlm,
		duration_ms: durationMs,
	});
	return emptyConsolidationResult("skipped", queueItems.length, reason);
}

async function handleFailedBatch(
	config: BatchRunnerConfig,
	queueItems: readonly FamilyConsolidationQueueItem[],
	error: unknown,
	durationMs: number,
): Promise<ConsolidationRunResult> {
	const nonRetryable =
		error instanceof ConsolidationLlmError && !error.retryable;
	let maxObservedRetry = 0;
	await config.repository.withTransaction(async (tx) => {
		for (const item of queueItems) {
			const nextRetry = item.retryCount + 1;
			if (nextRetry > maxObservedRetry) maxObservedRetry = nextRetry;
			const nextStatus =
				nonRetryable || nextRetry >= config.maxQueueRetries
					? "failed"
					: "pending";
			await tx.updateConsolidationStatus(item.id, nextStatus, {
				incrementRetry: true,
			});
		}
	});
	const safeFailure =
		error instanceof ConsolidationLlmError
			? { ...failureFields(error), reason: error.reason }
			: failureFields(error);
	config.logger?.error("Family memory consolidation failed", {
		event: "family_memory_consolidate",
		outcome: "failed",
		processed_count: queueItems.length,
		retry_count: maxObservedRetry,
		uses_dedicated_llm: config.usesDedicatedLlm,
		...safeFailure,
		duration_ms: durationMs,
	});
	return emptyConsolidationResult(
		"failed",
		queueItems.length,
		String(safeFailure.reason),
	);
}

async function claimPendingBatch(
	repository: FamilyMemoryRepository,
	batchSize: number,
): Promise<FamilyConsolidationQueueItem[]> {
	return repository.withTransaction(async (tx) => {
		const pending = await tx.listConsolidationQueue({
			status: "pending",
			limit: batchSize,
		});
		for (const item of pending) {
			await tx.updateConsolidationStatus(item.id, "processing");
		}
		return pending;
	});
}

async function runClaimedBatch(
	config: BatchRunnerConfig,
	claimed: readonly FamilyConsolidationQueueItem[],
	signal: AbortSignal,
	startedAt: number,
): Promise<ConsolidationRunResult> {
	let processing = claimed;
	config.logger?.info("Family memory consolidation started", {
		event: "family_memory_consolidate",
		processed_count: processing.length,
		uses_dedicated_llm: config.usesDedicatedLlm,
	});
	try {
		const existingContext = await loadExistingContext(
			config.repository,
			claimed,
		);
		const prepared = buildConsolidationMessages(claimed, existingContext);
		if (prepared.queueItems.length < claimed.length) {
			// 予算外の発話はLLM未送信。試行回数を増やさず後続バッチへ戻す。
			await config.repository.withTransaction(async (tx) => {
				for (const item of claimed.slice(prepared.queueItems.length)) {
					await tx.updateConsolidationStatus(item.id, "pending");
				}
			});
			processing = prepared.queueItems;
		}
		if (!config.usesDedicatedLlm)
			await waitUntilStreamsIdle(config.streamActivity, signal);
		const messages = prepared.messages;
		const rawPatch = await config.llmClient.generatePatch({ messages, signal });
		const patch = parseConsolidationPatch(rawPatch);
		const counts = await applyConsolidationPatch({
			repository: config.repository,
			patch,
			queueItems: processing,
		});
		config.logger?.info("Family memory consolidation succeeded", {
			event: "family_memory_consolidate",
			outcome: "success",
			processed_count: processing.length,
			added_count: counts.added,
			updated_count: counts.updated,
			deleted_count: counts.deleted,
			uses_dedicated_llm: config.usesDedicatedLlm,
			duration_ms: performance.now() - startedAt,
		});
		return { outcome: "success", processedCount: processing.length, ...counts };
	} catch (error) {
		const durationMs = performance.now() - startedAt;
		if (isAbortLike(error, signal)) {
			return handleCancelledBatch(config, processing, durationMs);
		}
		if (
			error instanceof ConsolidationParseError ||
			error instanceof ConsolidationApplyError
		) {
			return handleSkippedBatch(config, processing, error.reason, durationMs);
		}
		return handleFailedBatch(config, processing, error, durationMs);
	}
}

/**
 * 未処理の確定発話キューを最大 `MAX_BATCHES_PER_CYCLE` バッチ分まで順に統合する。
 * 失敗・スキップ・中断が起きた時点で当該サイクルを打ち切り、過度な連続実行を避ける。
 */
export async function runConsolidationCycle(
	config: BatchRunnerConfig,
	signal: AbortSignal,
	ensureRecovered: () => Promise<void>,
): Promise<ConsolidationRunResult> {
	let totalProcessed = 0;
	let totalAdded = 0;
	let totalUpdated = 0;
	let totalDeleted = 0;
	let finalOutcome: ConsolidationRunOutcome = "noop";
	let finalReason: string | undefined;

	for (let batch = 0; batch < MAX_BATCHES_PER_CYCLE; batch++) {
		if (signal.aborted) {
			return {
				outcome: "cancelled",
				processedCount: totalProcessed,
				added: totalAdded,
				updated: totalUpdated,
				deleted: totalDeleted,
				reason: "cancelled",
			};
		}
		const startedAt = performance.now();
		try {
			if (!config.usesDedicatedLlm)
				await waitUntilStreamsIdle(config.streamActivity, signal);
		} catch (error) {
			if (isAbortLike(error, signal)) {
				return {
					outcome: "cancelled",
					processedCount: totalProcessed,
					added: totalAdded,
					updated: totalUpdated,
					deleted: totalDeleted,
					reason: "cancelled",
				};
			}
			throw error;
		}
		await ensureRecovered();
		const claimed = await claimPendingBatch(
			config.repository,
			config.batchSize,
		);
		if (claimed.length === 0) break;
		const step = await runClaimedBatch(config, claimed, signal, startedAt);
		totalProcessed += step.processedCount;
		totalAdded += step.added;
		totalUpdated += step.updated;
		totalDeleted += step.deleted;
		finalOutcome = step.outcome;
		finalReason = step.reason;
		if (step.outcome !== "success") break;
	}
	return {
		outcome: finalOutcome,
		processedCount: totalProcessed,
		added: totalAdded,
		updated: totalUpdated,
		deleted: totalDeleted,
		reason: finalReason,
	};
}
