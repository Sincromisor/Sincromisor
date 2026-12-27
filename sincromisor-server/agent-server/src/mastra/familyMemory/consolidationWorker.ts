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
	start: () => Promise<void>;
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
	let timerDueAt = 0;
	let retryNotBefore = 0;
	let activeRun: Promise<ConsolidationRunResult> | undefined;

	const clearIdleTimer = () => {
		if (idleTimer !== undefined) {
			clearTimeout(idleTimer);
			idleTimer = undefined;
			timerDueAt = 0;
		}
	};

	const ensureRecovered = async (): Promise<void> => {
		if (recoveredStale) return;
		await config.repository.withTransaction(async (tx) => {
			for (;;) {
				const staleItems = await tx.listConsolidationQueue({
					status: "processing",
					limit: 500,
				});
				if (staleItems.length === 0) break;
				for (const item of staleItems)
					await tx.updateConsolidationStatus(item.id, "pending");
			}
		});
		recoveredStale = true;
	};

	const schedule = (delayMs: number): void => {
		if (stopped) return;
		clearIdleTimer();
		timerDueAt = Math.max(Date.now() + delayMs, retryNotBefore);
		idleTimer = setTimeout(
			() => {
				idleTimer = undefined;
				timerDueAt = 0;
				void startRunIfIdle();
			},
			Math.max(1, timerDueAt - Date.now()),
		);
		idleTimer.unref();
	};

	const schedulePending = async (): Promise<void> => {
		const pending = await config.repository.listConsolidationQueue({
			status: "pending",
			limit: 1,
		});
		if (stopped) return;
		if (pending.length === 0) {
			retryNotBefore = 0;
			return;
		}
		// 一時失敗を即時再実行せず、キュー先頭の試行回数で有限のバックオフを取る。
		const retry = pending[0].retryCount;
		const delayMs =
			retry > 0
				? Math.max(idleDelayMs, 1000) * 2 ** Math.min(retry - 1, 3)
				: idleDelayMs;
		retryNotBefore = retry > 0 ? Date.now() + delayMs : 0;
		if (!idleTimer || timerDueAt < retryNotBefore) {
			schedule(Math.max(delayMs, timerDueAt - Date.now()));
		}
	};

	const startRunIfIdle = (): Promise<ConsolidationRunResult> => {
		if (stopped) {
			return Promise.resolve(
				emptyConsolidationResult("cancelled", 0, "stopped"),
			);
		}
		if (activeRun) {
			// 稼働中は同じ実行を共有し、残存キューの次回予約は終了時に確定する。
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
				try {
					if (!stopped) await schedulePending();
				} catch (error) {
					config.logger?.error(
						"Family memory consolidation reschedule failed",
						{
							event: "family_memory_consolidate",
							outcome: "failed",
							...failureFields(error),
						},
					);
					if (!stopped && !idleTimer) schedule(Math.max(idleDelayMs, 1000));
				} finally {
					activeRun = undefined;
				}
			}
		})();
		activeRun = run;
		return run;
	};

	return {
		async start(): Promise<void> {
			if (stopped) return;
			await ensureRecovered();
			await schedulePending();
		},
		notifyActivity(): void {
			schedule(idleDelayMs);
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
			clearIdleTimer();
			if (!lifecycleController.signal.aborted) lifecycleController.abort();
			if (activeRun) await activeRun;
		},
		isRunning: () => activeRun !== undefined,
	};
}
