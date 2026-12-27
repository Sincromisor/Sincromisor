/**
 * 家族キャラクター記憶の非同期・自律統合ワーカーおよび記憶用 LLM クライアントを検証する。
 *
 * 実 LibSQL + スタブ HTTP LLM サーバー + 実 `protectStreamMemory` を用いて、
 * 追加・更新・重複統合・削除、二重処理防止、異常応答時の非破壊保護、
 * 会話ストリーム進行中の待機、専用 LLM/API キー分離、終了時キャンセルを確認する。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readConfig, resolveMemoryLlmConfig } from "../config.js";
import {
	buildChatCompletionsUrl,
	createConsolidationLlmClient,
} from "../familyMemory/consolidationLlmClient.js";
import {
	type ConsolidationLogger,
	createFamilyMemoryConsolidationWorker,
} from "../familyMemory/consolidationWorker.js";
import {
	createFamilyMemoryRepository,
	type FamilyMemoryRepository,
} from "../familyMemory/repository.js";
import { protectStreamMemory } from "../streamMemory.js";

const capturedBodySchema = z.object({
	model: z.string(),
	max_tokens: z.number(),
	messages: z.array(
		z.object({
			role: z.string(),
			content: z.string(),
		}),
	),
});

type CapturedRequest = {
	url: string;
	authorization?: string;
	body: z.infer<typeof capturedBodySchema>;
};

type StubServerHandle = {
	url: string;
	requests: CapturedRequest[];
	close: () => Promise<void>;
};

async function startStubLlmServer(
	handler: (
		req: IncomingMessage,
		res: ServerResponse,
		captured: CapturedRequest,
	) => Promise<void> | void,
): Promise<StubServerHandle> {
	const requests: CapturedRequest[] = [];
	const server: Server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const parsed = capturedBodySchema.parse(JSON.parse(raw));
		const captured: CapturedRequest = {
			url: req.url ?? "",
			authorization: req.headers.authorization,
			body: parsed,
		};
		requests.push(captured);
		await handler(req, res, captured);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert(address && typeof address !== "string");
	return {
		url: `http://127.0.0.1:${address.port}/v1`,
		requests,
		close: () => {
			server.closeAllConnections();
			return new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

function writeChatJson(res: ServerResponse, content: string): void {
	res.writeHead(200, { "Content-Type": "application/json" });
	res.end(
		JSON.stringify({
			id: "chatcmpl-test",
			object: "chat.completion",
			choices: [{ index: 0, message: { role: "assistant", content } }],
		}),
	);
}

async function createTempRepo(
	t: test.TestContext,
): Promise<FamilyMemoryRepository> {
	const dir = await mkdtemp(join(tmpdir(), "sincro-consolidate-"));
	const repo = createFamilyMemoryRepository({
		url: `file:${join(dir, "memory.db")}`,
	});
	await repo.initialize();
	t.after(async () => {
		await repo.close();
		await rm(dir, { recursive: true, force: true });
	});
	return repo;
}

function createLogRecorder() {
	const entries: Array<{
		level: "info" | "warn" | "error";
		message: string;
		fields?: Record<string, unknown>;
	}> = [];
	const logger: ConsolidationLogger = {
		info(message: string, fields?: Record<string, unknown>) {
			entries.push({ level: "info", message, fields });
		},
		warn(message: string, fields?: Record<string, unknown>) {
			entries.push({ level: "warn", message, fields });
		},
		error(message: string, fields?: Record<string, unknown>) {
			entries.push({ level: "error", message, fields });
		},
	};
	return { entries, logger };
}

test("確定済み会話から4層記憶の追加・更新・重複統合・削除が反映され、二重処理されない", async (t) => {
	const repo = await createTempRepo(t);
	await repo.upsertMember({
		userId: "user-taro",
		displayName: "太郎",
		role: "admin",
	});
	const sharedMain = await repo.createSharedMemory({
		category: "event",
		content: "来月温泉へ行く",
		importance: 3,
	});
	const sharedDup = await repo.createSharedMemory({
		category: "event",
		content: "来月の温泉旅行を検討中",
		importance: 2,
	});
	const oldNote = await repo.createSelfNote({
		content: "古い自己メモ",
		importance: 2,
	});
	await repo.enqueueConsolidation({
		sessionId: "sess-1",
		userId: "user-taro",
		userText:
			"来月の温泉は箱根に決まったよ！僕のこと『たろちゃん』って呼んでね。抹茶プリンも好き。",
		assistantText: "了解！たろちゃん、箱根の温泉楽しみだね。",
	});
	await repo.enqueueConsolidation({
		sessionId: "sess-1",
		userId: "user-hanako",
		userText: "私はクラシック音楽が好きだよ",
		assistantText: "素敵だね！今度おすすめの曲を教えて。",
	});

	const stub = await startStubLlmServer((_req, res, captured) => {
		assert.equal(captured.url, "/v1/chat/completions");
		const userPrompt = captured.body.messages[1].content;
		assert(userPrompt.includes(sharedMain.id));
		assert(userPrompt.includes(sharedDup.id));
		assert(userPrompt.includes(oldNote.id));
		writeChatJson(
			res,
			JSON.stringify({
				operations: [
					{
						op: "update",
						kind: "shared",
						id: sharedMain.id,
						category: "event",
						content: "来月は家族で箱根の温泉旅行へ行く",
						importance: 5,
					},
					{ op: "delete", kind: "shared", id: sharedDup.id },
					{
						op: "update",
						kind: "member_profile",
						user_id: "user-taro",
						nickname: "たろちゃん",
						relationship: "長男",
					},
					{
						op: "add",
						kind: "member",
						user_id: "user-taro",
						category: "preference",
						content: "太郎は抹茶プリンが好き",
						importance: 4,
					},
					{
						op: "add",
						kind: "member",
						user_id: "user-hanako",
						category: "preference",
						content: "花子はクラシック音楽が好き",
						importance: 4,
					},
					{
						op: "add",
						kind: "episode",
						speaker_user_id: "user-taro",
						summary: "箱根の温泉旅行の計画について話した",
						keywords: "箱根 温泉 旅行",
					},
					{
						op: "add",
						kind: "self_note",
						content: "家族の旅行計画を一緒に楽しむと喜ばれる",
						importance: 4,
					},
					{ op: "delete", kind: "self_note", id: oldNote.id },
				],
			}),
		);
	});
	t.after(() => stub.close());

	const { entries, logger } = createLogRecorder();
	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({
			url: stub.url,
			model: "gemma-4-E2B-it",
		}),
		idleSeconds: 45,
		usesDedicatedLlm: false,
		logger,
	});
	t.after(() => worker.stop());

	const first = await worker.triggerNow();
	assert.equal(first.outcome, "success");
	assert.equal(first.processedCount, 2);
	assert.equal(first.added, 4);
	assert.equal(first.updated, 2);
	assert.equal(first.deleted, 2);

	// 共有記憶: 更新＋重複削除が反映され、FTS5 も整合する。
	const sharedList = await repo.listSharedMemories();
	assert.equal(sharedList.length, 1);
	assert.equal(sharedList[0].id, sharedMain.id);
	assert.equal(sharedList[0].content, "来月は家族で箱根の温泉旅行へ行く");
	assert.equal(sharedList[0].importance, 5);
	assert.equal(await repo.getSharedMemory(sharedDup.id), undefined);

	// メンバープロフィール: 既存 admin ロールを維持したまま呼び方・関係性を更新。
	const taro = await repo.getMember("user-taro");
	assert.equal(taro?.nickname, "たろちゃん");
	assert.equal(taro?.relationship, "長男");
	assert.equal(taro?.role, "admin");
	const hanako = await repo.getMember("user-hanako");
	assert.equal(hanako?.role, "member");

	// メンバー記憶・エピソード・自己成長メモ
	assert.equal((await repo.listMemberMemories("user-taro")).length, 1);
	assert.equal((await repo.listMemberMemories("user-hanako")).length, 1);
	const episodes = await repo.searchEpisodes("箱根");
	assert.equal(episodes.length, 1);
	const notes = await repo.listSelfNotes();
	assert.equal(notes.length, 1);
	assert.equal(notes[0].content, "家族の旅行計画を一緒に楽しむと喜ばれる");

	// キュー行が done に遷移し、再実行しても LLM が二重呼出されない。
	const queueRows = await repo.listConsolidationQueue();
	assert(queueRows.every((row) => row.status === "done" && row.processedAt));
	const second = await worker.triggerNow();
	assert.equal(second.outcome, "noop");
	assert.equal(stub.requests.length, 1);

	// ログに件数は記録されるが、記憶本文や会話本文は含まれない。
	const serializedLogs = JSON.stringify(entries);
	assert(serializedLogs.includes('"event":"family_memory_consolidate"'));
	assert(serializedLogs.includes('"added_count":4'));
	assert(!serializedLogs.includes("箱根"));
	assert(!serializedLogs.includes("抹茶プリン"));
});

test("無発話アイドルタイマーがデバウンス後に自動起動して未処理キューを統合する", async (t) => {
	const repo = await createTempRepo(t);
	await repo.enqueueConsolidation({
		sessionId: "sess-idle",
		userId: "local-default",
		userText: "日曜日はピクニックだよ",
		assistantText: "晴れるといいね！",
	});

	let resolveCompleted: (() => void) | undefined;
	const completed = new Promise<void>((resolve) => {
		resolveCompleted = resolve;
	});
	const stub = await startStubLlmServer((_req, res) => {
		writeChatJson(
			res,
			JSON.stringify({
				operations: [
					{
						op: "add",
						kind: "shared",
						category: "event",
						content: "日曜日はピクニック",
						importance: 3,
					},
				],
			}),
		);
		resolveCompleted?.();
	});
	t.after(() => stub.close());

	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({ url: stub.url, model: "test" }),
		idleSeconds: 0.08,
		usesDedicatedLlm: false,
	});
	t.after(() => worker.stop());

	worker.notifyActivity();
	await delay(40);
	// デバウンスリセット: まだ発火していないこと。
	assert.equal(stub.requests.length, 0);
	worker.notifyActivity();
	await completed;
	// DB コミット完了まで待機する。
	for (let i = 0; i < 20; i++) {
		const pending = await repo.listConsolidationQueue({ status: "pending" });
		if (pending.length === 0 && !worker.isRunning()) break;
		await delay(20);
	}
	assert.equal(stub.requests.length, 1);
	assert.equal((await repo.listSharedMemories()).length, 1);
	assert.equal(
		(await repo.listConsolidationQueue({ status: "done" })).length,
		1,
	);
});

test("不正JSON・スキーマ違反・存在しないID・HTTP 500・タイムアウト時に既存記憶を破壊せず安全に継続する", async (t) => {
	const repo = await createTempRepo(t);
	const existing = await repo.createSharedMemory({
		category: "fact",
		content: "壊れてはいけない既存の家族記憶",
		importance: 5,
	});

	let mode:
		| "invalid_json"
		| "schema_error"
		| "missing_id"
		| "http_500"
		| "timeout" = "invalid_json";
	const stub = await startStubLlmServer(async (req, res) => {
		if (mode === "invalid_json") {
			writeChatJson(res, "{壊れたJSON");
			return;
		}
		if (mode === "schema_error") {
			// 範囲外の importance と禁止フィールド role を含む不正パッチ
			writeChatJson(
				res,
				JSON.stringify({
					operations: [
						{
							op: "update",
							kind: "member_profile",
							user_id: "user-taro",
							role: "admin",
						},
					],
				}),
			);
			return;
		}
		if (mode === "missing_id") {
			// 有効な add の後に存在しない ID の delete が続くパッチ -> 全体ロールバック必須
			writeChatJson(
				res,
				JSON.stringify({
					operations: [
						{
							op: "add",
							kind: "shared",
							category: "fact",
							content: "ロールバックされるべき一時記憶",
							importance: 3,
						},
						{ op: "delete", kind: "shared", id: "non-existent-id" },
					],
				}),
			);
			return;
		}
		if (mode === "http_500") {
			res.writeHead(500, { "Content-Type": "text/plain" });
			res.end("internal error body with secret-noise");
			return;
		}
		await new Promise<void>((resolve) => {
			req.once("close", resolve);
			res.once("close", resolve);
		});
	});
	t.after(() => stub.close());

	const { entries, logger } = createLogRecorder();
	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({
			url: stub.url,
			model: "test",
			timeoutMs: 80,
			maxRetries: 1,
			retryDelayMs: 10,
		}),
		idleSeconds: 45,
		usesDedicatedLlm: false,
		maxQueueRetries: 2,
		logger,
	});
	t.after(() => worker.stop());

	// 1. 不正 JSON -> skipped
	mode = "invalid_json";
	const q1 = await repo.enqueueConsolidation({
		sessionId: "s-bad-1",
		userId: "local-default",
		userText: "発話1",
		assistantText: "応答1",
	});
	const r1 = await worker.triggerNow();
	assert.equal(r1.outcome, "skipped");
	assert.equal(r1.reason, "invalid_json");
	assert.equal(
		(await repo.listConsolidationQueue({ sessionId: "s-bad-1" }))[0].status,
		"skipped",
	);
	assert.equal(
		q1.id,
		(await repo.listConsolidationQueue({ sessionId: "s-bad-1" }))[0].id,
	);

	// 2. スキーマ違反 -> skipped
	mode = "schema_error";
	await repo.enqueueConsolidation({
		sessionId: "s-bad-2",
		userId: "local-default",
		userText: "発話2",
		assistantText: "応答2",
	});
	const r2 = await worker.triggerNow();
	assert.equal(r2.outcome, "skipped");
	assert.equal(r2.reason, "schema_violation");

	// 3. 存在しない ID -> トランザクション全体ロールバック & skipped
	mode = "missing_id";
	await repo.enqueueConsolidation({
		sessionId: "s-bad-3",
		userId: "local-default",
		userText: "発話3",
		assistantText: "応答3",
	});
	const r3 = await worker.triggerNow();
	assert.equal(r3.outcome, "skipped");
	assert.equal(r3.reason, "invalid_target_id");

	// 4. HTTP 500 -> リトライ上限到達で failed
	mode = "http_500";
	await repo.enqueueConsolidation({
		sessionId: "s-bad-4",
		userId: "local-default",
		userText: "発話4",
		assistantText: "応答4",
	});
	const r4a = await worker.triggerNow();
	assert.equal(r4a.outcome, "failed");
	assert.equal(
		(await repo.listConsolidationQueue({ sessionId: "s-bad-4" }))[0].status,
		"pending",
	);
	const r4b = await worker.triggerNow();
	assert.equal(r4b.outcome, "failed");
	assert.equal(
		(await repo.listConsolidationQueue({ sessionId: "s-bad-4" }))[0].status,
		"failed",
	);

	// 5. タイムアウト -> failed（既存記憶非破壊）
	mode = "timeout";
	await repo.enqueueConsolidation({
		sessionId: "s-bad-5",
		userId: "local-default",
		userText: "発話5",
		assistantText: "応答5",
	});
	const r5 = await worker.triggerNow();
	assert.equal(r5.outcome, "failed");
	assert.equal(r5.reason, "timeout");

	// 既存記憶が完全に維持され、ロールバック対象が混入していないこと。
	const sharedAfter = await repo.listSharedMemories();
	assert.equal(sharedAfter.length, 1);
	assert.equal(sharedAfter[0].id, existing.id);
	assert.equal(sharedAfter[0].content, existing.content);
	assert(!JSON.stringify(entries).includes("secret-noise"));
});

test("会話ストリーム進行中は統合ジョブが待機し、ストリーム完了後に実行される", async (t) => {
	const repo = await createTempRepo(t);
	await repo.enqueueConsolidation({
		sessionId: "s-wait",
		userId: "local-default",
		userText: "待機の検証",
		assistantText: "了解",
	});

	const stub = await startStubLlmServer((_req, res) => {
		writeChatJson(
			res,
			JSON.stringify({
				operations: [
					{
						op: "add",
						kind: "shared",
						category: "topic",
						content: "ストリーム完了後に統合された記憶",
						importance: 3,
					},
				],
			}),
		);
	});
	t.after(() => stub.close());

	// 最小 MemoryStorage で実 protectStreamMemory を構築し、進行中ストリームを模擬する。
	const guard = protectStreamMemory({
		saveMessages: async (args) => ({ messages: args.messages }),
	});

	let releaseStream: (() => void) | undefined;
	const streamDoneGate = new Promise<void>((resolve) => {
		releaseStream = resolve;
	});
	const encoder = new TextEncoder();
	const sseStream = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(
				encoder.encode(
					'data: {"type":"text-delta","payload":{"text":"途中"}}\n\n',
				),
			);
			await streamDoneGate;
			controller.enqueue(
				encoder.encode(
					'data: {"type":"finish","payload":{"stepResult":{"reason":"stop","isContinued":false}}}\n\n',
				),
			);
			controller.close();
		},
	});
	const fakeContext = {
		req: {
			raw: new Request("http://127.0.0.1/api/agents/sincromisor-family/stream"),
		},
		res: new Response(sseStream, { status: 200 }),
	};

	await guard.wrapStream(
		fakeContext,
		async () => {},
		"sincromisor:active-chat",
	);
	const reader = fakeContext.res.body?.getReader();
	assert(reader);
	await reader.read();
	assert.equal(guard.getActiveStreamCount(), 1);

	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({ url: stub.url, model: "test" }),
		streamActivity: guard,
		idleSeconds: 45,
		usesDedicatedLlm: false,
	});
	t.after(() => worker.stop());

	const consolidationPromise = worker.triggerNow();
	await delay(80);
	// ストリーム進行中は LLM 呼び出しが延期されていること。
	assert.equal(stub.requests.length, 0);

	// ストリームを完了させると待機解除されて統合が実行される。
	releaseStream?.();
	while (!(await reader.read()).done) {
		// ストリーム終端まで読み切る。
	}
	assert.equal(guard.getActiveStreamCount(), 0);

	const result = await consolidationPromise;
	assert.equal(result.outcome, "success");
	assert.equal(stub.requests.length, 1);
	assert.equal((await repo.listSharedMemories()).length, 1);
});

test("記憶用LLM未指定時は会話用へフォールバックし、明示指定時は専用URL・Bearer認証を使う（秘密非漏洩）", async (t) => {
	assert.equal(
		buildChatCompletionsUrl("http://llama-server:8080/v1"),
		"http://llama-server:8080/v1/chat/completions",
	);
	assert.equal(
		buildChatCompletionsUrl("http://llama-server:8080/v1/"),
		"http://llama-server:8080/v1/chat/completions",
	);
	assert.equal(
		buildChatCompletionsUrl("https://api.example.test"),
		"https://api.example.test/v1/chat/completions",
	);
	assert.equal(
		buildChatCompletionsUrl(
			"https://api.example.test/custom/v1/chat/completions",
		),
		"https://api.example.test/custom/v1/chat/completions",
	);

	const convStub = await startStubLlmServer((_req, res) => {
		writeChatJson(res, JSON.stringify({ operations: [] }));
	});
	const memStub = await startStubLlmServer((_req, res) => {
		if (memFailStatus !== undefined) {
			res.writeHead(memFailStatus, { "Content-Type": "text/plain" });
			res.end("unauthorized secret-leak-check");
			return;
		}
		writeChatJson(res, JSON.stringify({ operations: [] }));
	});
	t.after(async () => {
		await convStub.close();
		await memStub.close();
	});

	let memFailStatus: number | undefined;
	const baseEnv = {
		SINCRO_AGENT_ADMIN_TOKEN: "test-only-token-with-at-least-32-characters",
		SINCRO_AGENT_LLM_URL: convStub.url,
		SINCRO_AGENT_LLM_MODEL: "conv-model",
	};

	// 1. 未指定 -> 会話用 URL / モデルへフォールバック、Authorization なし
	const fallbackResolved = resolveMemoryLlmConfig(readConfig(baseEnv));
	const fallbackClient = createConsolidationLlmClient(fallbackResolved);
	await fallbackClient.generatePatch({
		messages: [{ role: "user", content: "hi" }],
	});
	assert.equal(convStub.requests.length, 1);
	assert.equal(convStub.requests[0].body.model, "conv-model");
	assert.equal(convStub.requests[0].authorization, undefined);
	assert.equal(memStub.requests.length, 0);

	// 2. 明示指定 -> 専用 URL / モデル・Bearer 認証ヘッダーを使用
	const secretKey = "sk-very-secret-memory-token";
	const dedicatedResolved = resolveMemoryLlmConfig(
		readConfig({
			...baseEnv,
			SINCRO_AGENT_MEMORY_LLM_URL: memStub.url.replace(/\/v1$/, ""),
			SINCRO_AGENT_MEMORY_LLM_MODEL: "dedicated-memory-model",
			SINCRO_AGENT_MEMORY_LLM_API_KEY: secretKey,
		}),
	);
	const dedicatedClient = createConsolidationLlmClient({
		...dedicatedResolved,
		maxRetries: 0,
	});
	await dedicatedClient.generatePatch({
		messages: [{ role: "user", content: "hi" }],
	});
	assert.equal(memStub.requests.length, 1);
	assert.equal(memStub.requests[0].body.model, "dedicated-memory-model");
	assert.equal(memStub.requests[0].authorization, `Bearer ${secretKey}`);

	// 3. 認証エラー時も秘密値・応答本文がエラーおよびログへ漏れないこと。
	memFailStatus = 401;
	const repo = await createTempRepo(t);
	await repo.enqueueConsolidation({
		sessionId: "s-auth-fail",
		userId: "local-default",
		userText: "認証失敗テスト",
		assistantText: "了解",
	});
	const { entries, logger } = createLogRecorder();
	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: dedicatedClient,
		idleSeconds: 45,
		usesDedicatedLlm: true,
		logger,
	});
	t.after(() => worker.stop());

	const result = await worker.triggerNow();
	assert.equal(result.outcome, "failed");
	// 非リトライ対象（401）は即時 failed へ遷移する。
	assert.equal(
		(await repo.listConsolidationQueue({ sessionId: "s-auth-fail" }))[0].status,
		"failed",
	);
	const serializedLogs = JSON.stringify(entries);
	assert(!serializedLogs.includes(secretKey));
	assert(!serializedLogs.includes("secret-leak-check"));
	assert(serializedLogs.includes('"http_status":401'));
});

test("stop() で進行中統合リクエストを AbortSignal 中断し、processing 行を pending へ戻して安全終了する", async (t) => {
	const repo = await createTempRepo(t);
	const item = await repo.enqueueConsolidation({
		sessionId: "s-abort",
		userId: "local-default",
		userText: "終了時中断テスト",
		assistantText: "了解",
	});

	let notifyRequestReceived: (() => void) | undefined;
	const requestReceived = new Promise<void>((resolve) => {
		notifyRequestReceived = resolve;
	});
	let serverObservedClose = false;
	const stub = await startStubLlmServer(async (req, res) => {
		notifyRequestReceived?.();
		await new Promise<void>((resolve) => {
			const done = () => {
				serverObservedClose = true;
				resolve();
			};
			req.once("close", done);
			res.once("close", done);
		});
	});
	t.after(() => stub.close());

	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({
			url: stub.url,
			model: "test",
			timeoutMs: 10_000,
			maxRetries: 0,
		}),
		idleSeconds: 0.05,
		usesDedicatedLlm: false,
	});

	const runPromise = worker.triggerNow();
	await requestReceived;
	assert.equal(worker.isRunning(), true);

	await worker.stop();
	const result = await runPromise;
	assert.equal(result.outcome, "cancelled");
	assert.equal(worker.isRunning(), false);
	await delay(20);
	assert.equal(serverObservedClose, true);

	// 中断された行は retry_count を増やさず pending へ戻っていること。
	const rows = await repo.listConsolidationQueue({ sessionId: "s-abort" });
	assert.equal(rows.length, 1);
	assert.equal(rows[0].id, item.id);
	assert.equal(rows[0].status, "pending");
	assert.equal(rows[0].retryCount, 0);

	// 停止後の notifyActivity は何もしないこと。
	worker.notifyActivity();
	await delay(80);
	assert.equal(stub.requests.length, 1);
});

test("前回異常終了で残った processing 行を初回実行時に pending へ復旧して処理する", async (t) => {
	const repo = await createTempRepo(t);
	const stale = await repo.enqueueConsolidation({
		sessionId: "s-stale",
		userId: "local-default",
		userText: "復旧対象の発話",
		assistantText: "了解",
	});
	await repo.updateConsolidationStatus(stale.id, "processing");

	const stub = await startStubLlmServer((_req, res) => {
		writeChatJson(
			res,
			JSON.stringify({
				operations: [
					{
						op: "add",
						kind: "self_note",
						content: "復旧後に保存されたメモ",
						importance: 3,
					},
				],
			}),
		);
	});
	t.after(() => stub.close());

	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({ url: stub.url, model: "test" }),
		idleSeconds: 45,
		usesDedicatedLlm: false,
	});
	t.after(() => worker.stop());

	const result = await worker.triggerNow();
	assert.equal(result.outcome, "success");
	assert.equal(result.processedCount, 1);
	assert.equal((await repo.listSelfNotes()).length, 1);
	assert.equal(
		(await repo.listConsolidationQueue({ sessionId: "s-stale" }))[0].status,
		"done",
	);
});

test("大きな記憶と会話を予算内に縮小し、専用LLMで全行を後続バッチ処理する", async (t) => {
	const repo = await createTempRepo(t);
	const { CONSOLIDATION_INPUT_BUDGET, CONSOLIDATION_OUTPUT_TOKENS } =
		await import("../familyMemory/consolidationPrompt.js");
	for (let i = 0; i < 7; i++) {
		await repo.enqueueConsolidation({
			sessionId: `long-${i}`,
			userId: "local-default",
			userText: `発話${i}:` + "長文".repeat(2000),
			assistantText: "返答".repeat(2000),
		});
		await repo.createSharedMemory({
			category: "fact",
			content: "記憶".repeat(1000),
			importance: 5,
		});
	}
	const seen = new Set<string>();
	const stub = await startStubLlmServer((_req, res, request) => {
		assert.equal(request.body.max_tokens, CONSOLIDATION_OUTPUT_TOKENS);
		assert(
			request.body.messages.reduce(
				(n, m) => n + Buffer.byteLength(m.content),
				0,
			) <= CONSOLIDATION_INPUT_BUDGET,
		);
		for (const match of request.body.messages[1].content.matchAll(
			/session_id=(long-\d+)/g,
		)) {
			assert(!seen.has(match[1]));
			seen.add(match[1]);
		}
		writeChatJson(res, JSON.stringify({ operations: [] }));
	});
	t.after(() => stub.close());
	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({ url: stub.url, model: "test" }),
		idleSeconds: 45,
		usesDedicatedLlm: true,
		streamActivity: {
			getActiveStreamCount: () => 1,
			waitForIdleStreams: async () => {
				throw new Error("dedicated LLM must not wait");
			},
		},
	});
	t.after(() => worker.stop());
	assert.equal((await worker.triggerNow()).processedCount, 7);
	assert(stub.requests.length > 1);
	assert.equal(seen.size, 7);
	assert.equal(
		(await repo.listConsolidationQueue({ status: "done" })).length,
		7,
	);
});

test("起動残存行と一時失敗は追加の発話なしで自動再試行する", async (t) => {
	const repo = await createTempRepo(t);
	const stale = await repo.enqueueConsolidation({
		sessionId: "startup",
		userId: "local-default",
		userText: "起動",
		assistantText: "返答",
	});
	await repo.updateConsolidationStatus(stale.id, "processing");
	let requests = 0;
	const requestTimes: number[] = [];
	const stub = await startStubLlmServer((_req, res) => {
		requestTimes.push(performance.now());
		if (++requests === 1) {
			res.writeHead(503);
			res.end();
			return;
		}
		writeChatJson(res, JSON.stringify({ operations: [] }));
	});
	t.after(() => stub.close());
	const worker = createFamilyMemoryConsolidationWorker({
		repository: repo,
		llmClient: createConsolidationLlmClient({
			url: stub.url,
			model: "test",
			maxRetries: 0,
		}),
		idleSeconds: 0.01,
		usesDedicatedLlm: true,
	});
	t.after(() => worker.stop());
	await worker.start();
	for (
		let i = 0;
		i < 200 &&
		(await repo.listConsolidationQueue({ status: "done" })).length === 0;
		i++
	)
		await delay(20);
	assert.equal(requests, 2);
	assert(requestTimes[1] - requestTimes[0] >= 990);
	const [row] = await repo.listConsolidationQueue();
	assert.equal(row.status, "done");
	assert.equal(row.retryCount, 1);
});

test("未知エピソード話者のパッチは全操作を巻き戻し、バッチ内話者は受理する", async (t) => {
	const repo = await createTempRepo(t);
	await repo.enqueueConsolidation({
		sessionId: "episode",
		userId: "known-in-batch",
		userText: "話",
		assistantText: "返答",
	});
	const { applyConsolidationPatch } = await import(
		"../familyMemory/consolidationApplier.js"
	);
	const { parseConsolidationPatch } = await import(
		"../familyMemory/consolidationSchema.js"
	);
	const queueItems = await repo.listConsolidationQueue();
	const shared = {
		op: "add",
		kind: "shared",
		category: "fact",
		content: "破棄対象",
		importance: 3,
	};
	const episode = {
		op: "add",
		kind: "episode",
		speaker_user_id: "unknown-id",
		summary: "思い出",
	};
	await assert.rejects(
		applyConsolidationPatch({
			repository: repo,
			queueItems,
			patch: parseConsolidationPatch(
				JSON.stringify({ operations: [shared, episode] }),
			),
		}),
	);
	assert.equal((await repo.listSharedMemories()).length, 0);
	await applyConsolidationPatch({
		repository: repo,
		queueItems,
		patch: parseConsolidationPatch(
			JSON.stringify({
				operations: [{ ...episode, speaker_user_id: "known-in-batch" }],
			}),
		),
	});
	assert.equal((await repo.listEpisodes()).length, 1);
});

test("記憶統合HTTPリダイレクト先へ接続しない", async (t) => {
	const destination = await startStubLlmServer((_req, res) =>
		writeChatJson(res, JSON.stringify({ operations: [] })),
	);
	const origin = await startStubLlmServer((_req, res) => {
		res.writeHead(307, { location: destination.url + "/chat/completions" });
		res.end();
	});
	t.after(async () => {
		await origin.close();
		await destination.close();
	});
	const client = createConsolidationLlmClient({
		url: origin.url,
		model: "test",
		apiKey: "secret-test",
		maxRetries: 0,
	});
	await assert.rejects(
		client.generatePatch({ messages: [{ role: "user", content: "test" }] }),
	);
	assert.equal(destination.requests.length, 0);
});
