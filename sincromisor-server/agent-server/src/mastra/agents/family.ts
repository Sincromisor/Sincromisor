/**
 * 家族キャラクター用エージェント（`sincromisor-family`）を生成する。
 *
 * 会話中は読み取り専用の予算内スナップショット注入のみを行い、応答中の記憶書き込みツールを持たない。
 * 既存の `sincromisor-character` とは独立した ID・初期指示・入力プロセッサで構成する。
 */
import { Agent, type AgentConfig } from "@mastra/core/agent";
import type { MastraCompositeStore } from "@mastra/core/storage";
import type { PinoLogger } from "@mastra/loggers";
import { Memory } from "@mastra/memory";
import { createFamilyMemoryInputProcessor } from "../familyMemory/promptProcessor.js";
import {
	DEFAULT_MEMORY_PROMPT_TOKEN_BUDGET,
	type FamilyMemoryReader,
} from "../familyMemory/types.js";
import { createServiceLogger } from "../logging.js";
import { stopOnToolFailure } from "../mcp.js";
import { familyInstructions } from "../prompts/family.js";
import { modelDiagnostics } from "../runtimeDiagnostics.js";

/** 家族キャラクターの登録 ID。`text-processor` の `family` バックエンド接続先と一致させる。 */
export const FAMILY_AGENT_ID = "sincromisor-family" as const;

/**
 * 呼出元が所有するモデル接続設定・保存領域・家族記憶リーダーを用いて `sincromisor-family` を生成する。
 */
export function createFamilyAgent({
	model,
	storage,
	familyMemory,
	tokenBudget = DEFAULT_MEMORY_PROMPT_TOKEN_BUDGET,
	logger = createServiceLogger(false),
}: {
	model: AgentConfig["model"];
	storage: MastraCompositeStore;
	familyMemory: FamilyMemoryReader;
	tokenBudget?: number;
	logger?: PinoLogger;
}): Agent {
	const diagnostics = modelDiagnostics(logger);
	const memoryInjector = createFamilyMemoryInputProcessor({
		repository: familyMemory,
		tokenBudget,
		logger,
	});
	return new Agent({
		id: FAMILY_AGENT_ID,
		name: "Sincromisorの家族キャラクター",
		instructions: familyInstructions,
		model,
		// HTTPストリーム切断時に生成を停止できるよう、Mastraの再接続用ストリームを無効にする。
		durable: false,
		maxRetries: 0,
		defaultOptions: { maxSteps: 5, modelSettings: { maxRetries: 0 } },
		inputProcessors: [diagnostics, memoryInjector],
		outputProcessors: [diagnostics, stopOnToolFailure],
		errorProcessors: [diagnostics],
		memory: new Memory({
			storage,
			// 同一 thread の直近会話文脈は Mastra Memory が保持し、セッション横断の長期記憶は専用リポジトリへ分離する。
			options: {
				lastMessages: 20,
				semanticRecall: false,
				workingMemory: { enabled: false },
				observationalMemory: false,
			},
		}),
	});
}
