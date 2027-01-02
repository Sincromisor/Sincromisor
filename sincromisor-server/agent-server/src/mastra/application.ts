/**
 * 会話用LLM、Editor、会話履歴、家族長期記憶リポジトリ、および HTTP ミドルウェアを組み立てる。
 *
 * 管理者認証は Studio と API で共通にし、既存の `sincromisor-character` と
 * 家族キャラクター `sincromisor-family` を独立した設定・プロセッサで共存させる。
 */
import { Mastra } from "@mastra/core";
import { type ContextWithMastra, SimpleAuth } from "@mastra/core/server";
import { MastraCompositeStore } from "@mastra/core/storage";
import { MastraEditor } from "@mastra/editor";
import { LibSQLStore } from "@mastra/libsql";
import { createCharacterAgent } from "./agents/character.js";
import { createFamilyAgent, FAMILY_AGENT_ID } from "./agents/family.js";
import { readConfig, resolveMemoryLlmConfig } from "./config.js";
import { ConversationModel } from "./conversationModel.js";
import { failureFields } from "./failureDiagnostics.js";
import { createSimpleAuthAdminAuthorizer } from "./familyMemory/adminAuth.js";
import { createFamilyMemoryAdminMiddleware } from "./familyMemory/adminRoutes.js";
import { createConsolidationCommitHook } from "./familyMemory/consolidationHook.js";
import { createConsolidationLlmClient } from "./familyMemory/consolidationLlmClient.js";
import {
	createFamilyMemoryConsolidationWorker,
	type FamilyMemoryConsolidationWorker,
} from "./familyMemory/consolidationWorker.js";
import {
	createFamilyMemoryRepository,
	type FamilyMemoryRepository,
} from "./familyMemory/repository.js";
import { createSerializedSqliteClient } from "./familyMemory/serializedClient.js";
import {
	parseSpeakerHeaders,
	resolveSpeakerRole,
	runWithSpeakerContext,
} from "./familyMemory/speakerContext.js";
import {
	conversationId,
	createServiceLogger,
	routeLibraryConsoleLogs,
} from "./logging.js";
import { connectMcp, readMcpConfig } from "./mcp.js";
import { observeMemoryOperations } from "./runtimeDiagnostics.js";
import {
	isValidSpeculativeId,
	protectStreamMemory,
	type StreamMemoryGuard,
} from "./streamMemory.js";

const config = readConfig(process.env);
const logger = createServiceLogger(config.SINCRO_LOG_CONVERSATION_ENABLED);
routeLibraryConsoleLogs(logger);

// Studio と API、および未対応 feedback の応答で同じ認証判定を使う。
const adminTokens = {
	[config.SINCRO_AGENT_ADMIN_TOKEN]: {
		id: "local-admin",
		name: "ローカル管理者",
	},
};
// SimpleAuth はプロパティ参照でトークンを照合するため、継承プロパティを除外する。
Object.setPrototypeOf(adminTokens, null);
const auth = new SimpleAuth({ tokens: adminTokens });
const mcp = await connectMcp(await readMcpConfig("/data/mcp.json"), logger);

// libSQL 未対応の feedback を提供可能と扱わないよう、未使用の監視保存領域を無効化する。
// Editor・会話履歴・家族長期記憶はすべて同じ DB ファイルを使う。
const databaseClient = createSerializedSqliteClient(config.SINCRO_AGENT_DB_URL);
const defaultStore = new LibSQLStore({
	id: "sincromisor-libsql",
	client: databaseClient,
});
if (defaultStore.stores.memory) {
	observeMemoryOperations(defaultStore.stores.memory, logger);
}
const guardMemory =
	defaultStore.stores.memory && protectStreamMemory(defaultStore.stores.memory);

/** 単一 LibSQL 上の家族長期記憶リポジトリ。起動時にスキーマ初期化を完了させる。 */
export const familyMemory: FamilyMemoryRepository =
	createFamilyMemoryRepository({
		client: databaseClient,
	});
await familyMemory.initialize();

const memoryLlmConfig = resolveMemoryLlmConfig(config);
const consolidationLlmClient = createConsolidationLlmClient({
	url: memoryLlmConfig.url,
	model: memoryLlmConfig.model,
	apiKey: memoryLlmConfig.apiKey,
});

/** 確定発話からアイドル時に自律記憶統合を実行する単一ワーカー。 */
export const familyMemoryConsolidation: FamilyMemoryConsolidationWorker =
	createFamilyMemoryConsolidationWorker({
		repository: familyMemory,
		llmClient: consolidationLlmClient,
		streamActivity: guardMemory,
		idleSeconds: config.SINCRO_AGENT_MEMORY_IDLE_SECONDS,
		usesDedicatedLlm: !memoryLlmConfig.usesConversationLlm,
		logger,
	});

await familyMemoryConsolidation.start();

// Mastra.shutdown() で進行中の記憶統合を先に安全停止してから LibSQL 接続を解放する。
const closeDefaultStore = defaultStore.close.bind(defaultStore);
defaultStore.close = async () => {
	await familyMemoryConsolidation.stop();
	await closeDefaultStore();
};

const storage = new MastraCompositeStore({
	id: "sincromisor-storage",
	default: defaultStore,
	domains: { observability: false },
});

const llmModel = new ConversationModel({
	providerId:
		config.SINCRO_LLM_ENGINE === "external"
			? "openai-compatible"
			: "llama-server",
	api: "chat",
	...(config.SINCRO_AGENT_LLM_API_KEY
		? { apiKey: config.SINCRO_AGENT_LLM_API_KEY }
		: {}),
	modelId: config.SINCRO_AGENT_LLM_MODEL,
	url: config.SINCRO_AGENT_LLM_URL,
});

const character = createCharacterAgent({
	model: llmModel,
	storage,
	logger,
});

const family = createFamilyAgent({
	model: llmModel,
	storage,
	familyMemory,
	tokenBudget: config.SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET,
	logger,
});

type StreamRequestContext = {
	agentId: string;
	isFamilyAgent: boolean;
	sessionId?: string;
	speculativeId?: string;
	speaker?: ReturnType<typeof parseSpeakerHeaders>;
	logIds: Record<string, string | boolean>;
};

async function resolveRequestSpeaker(headers: Headers) {
	const speaker = parseSpeakerHeaders(headers);
	try {
		return await resolveSpeakerRole(speaker, familyMemory);
	} catch (error) {
		// 登録を確認できない場合は通常会話を維持し、個人記憶の参照と統合を抑止する。
		logger.warn("Family speaker role lookup failed", {
			event: "family_memory_inject",
			outcome: "fallback_empty",
			speaker_id: speaker.userId,
			...failureFields(error),
		});
		return { ...speaker, role: "guest" as const };
	}
}

async function parseStreamRequest(
	c: ContextWithMastra,
): Promise<StreamRequestContext | Response> {
	// 生の要求を再読込みする生成ルートのため、複製から会話 ID だけを読む。
	let sessionId: string | undefined;
	try {
		sessionId = conversationId(await c.req.raw.clone().json());
	} catch {
		/* 不正 JSON の応答は本来のルートへ委ねる。 */
	}
	const rawSpeculativeId = c.req.raw.headers.get("x-sincro-speculative-id");
	const speculativeId =
		rawSpeculativeId !== null ? rawSpeculativeId.trim() : undefined;
	if (rawSpeculativeId !== null) {
		// 投機ヘッダー付与時は thread と ID の整合を厳格検証し、guardMemory 素通りによる即コミットを防ぐ。
		if (
			!sessionId ||
			!speculativeId ||
			!isValidSpeculativeId(speculativeId, sessionId)
		) {
			return c.json(
				{ error: "Invalid speculative request header or session thread" },
				400,
			);
		}
	}
	const agentId = c.req.param("agentId") ?? "";
	const isFamilyAgent = agentId === FAMILY_AGENT_ID;
	const speaker = isFamilyAgent
		? await resolveRequestSpeaker(c.req.raw.headers)
		: undefined;
	const logIds: Record<string, string | boolean> = {
		...(agentId ? { agent_id: agentId } : {}),
		...(speaker ? { speaker_id: speaker.userId } : {}),
		...(sessionId
			? {
					session_id: sessionId,
					thread_id: `sincromisor:${sessionId}`,
					...(speculativeId ? { speculative: true } : {}),
				}
			: {}),
	};
	return { agentId, isFamilyAgent, sessionId, speculativeId, speaker, logIds };
}

async function handleAgentStream(
	c: ContextWithMastra,
	next: () => Promise<void>,
	memoryGuard: StreamMemoryGuard | undefined,
): Promise<Response | undefined> {
	if (!(await auth.getCurrentUser(c.req.raw))) {
		await next();
		return undefined;
	}
	const parsed = await parseStreamRequest(c);
	if (parsed instanceof Response) return parsed;
	const { isFamilyAgent, sessionId, speculativeId, speaker, logIds } = parsed;
	const onCommitted =
		isFamilyAgent && sessionId && speaker
			? createConsolidationCommitHook({
					queueStore: familyMemory,
					sessionId,
					speaker,
					logger,
					onEnqueued: () => familyMemoryConsolidation.notifyActivity(),
				})
			: undefined;

	const start = performance.now();
	logger.info("Agent request started", {
		event: "agent_request_started",
		...logIds,
	});
	const executeStream = async () => {
		if (sessionId && memoryGuard) {
			await memoryGuard.wrapStream(
				c,
				next,
				`sincromisor:${sessionId}`,
				speculativeId,
				onCommitted,
			);
		} else {
			await next();
		}
	};

	try {
		if (speaker) {
			await runWithSpeakerContext(speaker, executeStream);
		} else {
			await executeStream();
		}
		// SSE の応答を渡した時点であり、生成本文の正常完了を意味しない。
		logger.info("Agent request dispatched", {
			event: "agent_request_dispatched",
			...logIds,
			status: c.res.status,
			duration_ms: performance.now() - start,
		});
		return undefined;
	} catch (error) {
		const fields = failureFields(error);
		logger[fields.reason === "cancelled" ? "info" : "error"](
			"Agent request failed",
			{
				event: "agent_request_failed",
				...fields,
				outcome: fields.reason === "cancelled" ? "cancelled" : "failed",
				...logIds,
				duration_ms: performance.now() - start,
			},
		);
		throw error;
	}
}

async function handleSpeculativeControl(
	c: ContextWithMastra,
	memoryGuard: StreamMemoryGuard | undefined,
): Promise<Response> {
	if (!(await auth.getCurrentUser(c.req.raw))) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	if (c.req.method !== "POST") {
		return c.json({ error: "Method Not Allowed" }, 405);
	}
	const action = c.req.param("action");
	if (action !== "commit" && action !== "discard") {
		return c.json({ error: "Not Found" }, 404);
	}
	let body: unknown;
	try {
		body = await c.req.raw.json();
	} catch {
		return c.json({ error: "Invalid JSON body" }, 400);
	}
	if (!body || typeof body !== "object") {
		return c.json({ error: "Invalid request payload" }, 400);
	}
	const sessionId =
		"session_id" in body && typeof body.session_id === "string"
			? body.session_id.trim()
			: "";
	const speculativeId =
		"speculative_id" in body && typeof body.speculative_id === "string"
			? body.speculative_id.trim()
			: "";
	if (!isValidSpeculativeId(speculativeId, sessionId)) {
		return c.json({ error: "Invalid session_id or speculative_id" }, 400);
	}
	const thread = `sincromisor:${sessionId}`;
	if (!memoryGuard) {
		return c.json(
			action === "commit"
				? { committed: false, pending: false }
				: { discarded: false },
			200,
		);
	}
	if (action === "commit") {
		const result = await memoryGuard.commitSpeculative(thread, speculativeId);
		return c.json(result, 200);
	}
	const result = memoryGuard.discardSpeculative(thread, speculativeId);
	return c.json(result, 200);
}

/** Mastra CLIの入口から公開し、HTTPサーバーが保存領域と生成要求の生存期間を管理する。 */
export const mastra = new Mastra({
	logger,
	agents: {
		"sincromisor-character": character,
		[FAMILY_AGENT_ID]: family,
	},
	tools: mcp.tools,
	storage,
	editor: new MastraEditor(),
	server: {
		host: "0.0.0.0",
		port: 4111,
		// 採用 Studio の Inbox は 501 でも定期取得する。未対応の一覧だけを例外化せず返す。
		// 前段 middleware なので SimpleAuth で認証を確認し、不正な要求は標準ルートへ委ねる。
		middleware: [
			{
				path: "/api/agents/:agentId/stream",
				handler: (c: ContextWithMastra, next: () => Promise<void>) =>
					handleAgentStream(c, next, guardMemory),
			},
			{
				// 投機的生成でステージングした会話履歴を TextProcessor からの明示指示で確定保存または破棄する。
				path: "/api/sincro/speculative/:action",
				handler: (c: ContextWithMastra) =>
					handleSpeculativeControl(c, guardMemory),
			},
			// 管理者認可保護下で家族長期記憶とメンバー情報をメンテナンスする HTTP API。
			createFamilyMemoryAdminMiddleware({
				repository: familyMemory,
				consolidation: familyMemoryConsolidation,
				authorize: createSimpleAuthAdminAuthorizer(auth),
				logger,
			}),
			{
				path: "/api/observability/feedback",
				handler: async (c: ContextWithMastra, next: () => Promise<void>) => {
					if (
						c.req.method === "GET" &&
						(await auth.getCurrentUser(c.req.raw))
					) {
						return c.json(
							{
								error: "Observability storage domain is not available",
							},
							501,
						);
					}
					await next();
				},
			},
		],
		cors: { origin: ["http://localhost:4111", "http://127.0.0.1:4111"] },
		auth,
	},
});
