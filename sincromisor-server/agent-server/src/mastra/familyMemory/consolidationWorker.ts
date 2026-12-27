/**
 * 家族キャラクター記憶の非同期・自律統合ワーカー（有界キュー＋単一ワーカー）の生存期間を管理する。
 *
 * 確定発話の追記通知（`notifyActivity`）ごとにアイドルタイマーをデバウンス更新し、
 * 無発話が `idleSeconds` 経過した時点または `triggerNow` 呼出時に単一ワーカーを実行する。
 * `stop()` はタイマー破棄と `AbortController` による進行中リクエスト中断の完了を待つ。
 */
import { failureFields } from "../failureDiagnostics.js";
import {
	type BatchRunnerConfig,
	type ConsolidationLogger,
	type ConsolidationRunOutcome,
	type ConsolidationRunResult,
	emptyConsolidationResult,
	runConsolidationCycle,
	type StreamActivityMonitor,
} from "./consolidationBatchRunner.js";
import type { ConsolidationLlmClient } from "./consolidationLlmClient.js";
import type { FamilyMemoryRepository } from "./repository.js";

export type {
	ConsolidationLogger,
	ConsolidationRunOutcome,
	ConsolidationRunResult,
	StreamActivityMonitor,
};

const DEFAULT_BATCH_SIZE = 10 as const;
const DEFAULT_MAX_QUEUE_RETRIES = 3 as const;

/** 非同期記憶統合ワーカーの公開操作境界。 */
export type FamilyMemoryConsolidationWorker = {
	notifyActivity: () => void;
	triggerNow: () => Promise<ConsolidationRunResult>;
	stop: () => Promise<void>;
	isRunning: () => boolean;
};

/** 記憶統合ワーカーの生成設定。 */
export type ConsolidationWorkerOptions = {
	repository: FamilyMemoryRepository;
	llmClient: ConsolidationLlmClient;
	idleSeconds: number;
	usesDedicatedLlm: boolean;
	streamActivity?: StreamActivityMonitor;
	batchSize?: number;
	maxQueueRetries?: number;
	logger?: ConsolidationLogger;
};

/**
 * 確定済み会話キューを非同期に統合する単一ワーカーを生成する。
 * 呼び出し元はプロセス終了時に `stop()` を await し、タイマーと進行中 LLM 要求を回収すること。
 */
export function createFamilyMemoryConsolidationWorker(
	options: ConsolidationWorkerOptions,
): FamilyMemoryConsolidationWorker {
	const config: BatchRunnerConfig = {
		repository: options.repository,
		llmClient: options.llmClient,
		usesDedicatedLlm: options.usesDedicatedLlm,
		streamActivity: options.streamActivity,
		batchSize: options.batchSize ?? DEFAULT_BATCH_SIZE,
		maxQueueRetries: options.maxQueueRetries ?? DEFAULT_MAX_QUEUE_RETRIES,
		logger: options.logger,
	};
	const idleDelayMs = Math.max(1, Math.round(options.idleSeconds * 1000));
	const lifecycleController = new AbortController();

	let stopped = false;
	let recoveredStale = false;
	let idleTimer: NodeJS.Timeout | undefined;
	let activeRun: Promise<ConsolidationRunResult> | undefined;
	let pendingFollowUp = false;

	const clearIdleTimer = () => {
		if (idleTimer !== undefined) {
			clearTimeout(idleTimer);
			idleTimer = undefined;
		}
	};

	const ensureRecovered = async (): Promise<void> => {
		if (recoveredStale) return;
		recoveredStale = true;
		const staleItems = await config.repository.listConsolidationQueue({
			status: "processing",
			limit: 500,
		});
		if (staleItems.length === 0) return;
		await config.repository.withTransaction(async (tx) => {
			for (const item of staleItems) {
				await tx.updateConsolidationStatus(item.id, "pending");
			}
		});
	};

	const startRunIfIdle = (): Promise<ConsolidationRunResult> => {
		if (stopped) {
			return Promise.resolve(emptyConsolidationResult("cancelled", 0, "stopped"));
		}
		if (activeRun) {
			// 有界キューとして後続実行要求を1件だけ予約し、無制限な積上げを防ぐ。
			pendingFollowUp = true;
			return activeRun;
		}
		const run = (async (): Promise<ConsolidationRunResult> => {
			try {
				return await runConsolidationCycle(
					config,
					lifecycleController.signal,
					ensureRecovered,
				);
			} catch (error) {
				// 予期しない内部例外でバックグラウンド処理がプロセスを落とさないように保護する。
				config.logger?.error("Family memory consolidation failed", {
					event: "family_memory_consolidate",
					outcome: "failed",
					uses_dedicated_llm: config.usesDedicatedLlm,
					...failureFields(error),
				});
				return emptyConsolidationResult("failed", 0, "unexpected_error");
			} finally {
				activeRun = undefined;
				if (pendingFollowUp && !stopped) {
					pendingFollowUp = false;
					void startRunIfIdle();
				}
			}
		})();
		activeRun = run;
		return run;
	};

	return {
		notifyActivity(): void {
			if (stopped) return;
			clearIdleTimer();
			idleTimer = setTimeout(() => {
				idleTimer = undefined;
				void startRunIfIdle();
			}, idleDelayMs);
			idleTimer.unref();
		},
		async triggerNow(): Promise<ConsolidationRunResult> {
			if (stopped) return emptyConsolidationResult("cancelled", 0, "stopped");
			clearIdleTimer();
			if (activeRun) {
				await activeRun;
				if (stopped) return emptyConsolidationResult("cancelled", 0, "stopped");
			}
			return startRunIfIdle();
		},
		async stop(): Promise<void> {
			stopped = true;
			pendingFollowUp = false;
			clearIdleTimer();
			if (!lifecycleController.signal.aborted) lifecycleController.abort();
			if (activeRun) await activeRun;
		},
		isRunning: () => activeRun !== undefined,
	};
}
