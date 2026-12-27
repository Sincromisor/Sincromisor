/**
 * 実 HTTP サーバー経由で `sincromisor-family` と `sincromisor-character` の共存、
 * 話者ヘッダーによる予算内スナップショット注入、発話取消・投機生成時のキュー保護を検証する。
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createNodeServer } from "@mastra/deployer/server";
import { z } from "zod";

const adminToken = "test-only-token-with-at-least-32-characters";

const llmRequestSchema = z.object({
	messages: z.array(
		z.object({
			role: z.string(),
			content: z.unknown(),
		}),
	),
	tools: z.unknown().optional(),
});

function portOf(server: Pick<Server, "address">): number {
	const address = server.address();
	assert(address && typeof address !== "string");
	return address.port;
}

test("家族エージェントの同期注入・話者切替・確定キュー保護とスペシャリスト共存を検証する", {
	timeout: 20_000,
}, async (t) => {
	assert(
		!existsSync("/data/mcp.json"),
		"Run without a deployment MCP configuration",
	);
	const cleanup: (() => Promise<unknown>)[] = [];
	t.after(async () => {
		for (const close of cleanup.reverse()) await close();
	});
	const directory = await mkdtemp(join(tmpdir(), "sincro-family-int-"));
	cleanup.push(() => rm(directory, { recursive: true, force: true }));

	const llmRequests: Array<{
		messages: Array<{ role: string; content: unknown }>;
		tools?: unknown;
	}> = [];
	let releaseSlow: (() => void) | undefined;
	let notifySlowStarted: (() => void) | undefined;
	const slowStarted = new Promise<void>((resolve) => {
		notifySlowStarted = resolve;
	});
	let notifyAbortStarted: (() => void) | undefined;
	const abortStarted = new Promise<void>((resolve) => {
		notifyAbortStarted = resolve;
	});

	const modelServer = createServer(async (req, response) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const parsed = llmRequestSchema.parse(JSON.parse(body));
		llmRequests.push(parsed);
		const lastUser = [...parsed.messages]
			.reverse()
			.find((m) => m.role === "user");
		const userText =
			typeof lastUser?.content === "string" ? lastUser.content : "";

		response.writeHead(200, { "Content-Type": "text/event-stream" });
		const writeChunk = (
			delta: Record<string, unknown>,
			finish: string | null,
		) => {
			response.write(
				`data: ${JSON.stringify({
					id: "test",
					object: "chat.completion.chunk",
					created: 0,
					model: "test",
					choices: [{ index: 0, delta, finish_reason: finish }],
				})}\n\n`,
			);
		};

		if (userText === "切断される発話") {
			writeChunk({ role: "assistant", content: "途中まで" }, null);
			notifyAbortStarted?.();
			await new Promise<void>((resolve) => {
				req.once("close", resolve);
				response.once("close", resolve);
			});
			return;
		}
		if (userText === "進行中投機コミット") {
			writeChunk({ role: "assistant", content: "先頭。" }, null);
			notifySlowStarted?.();
			await new Promise<void>((resolve) => {
				releaseSlow = resolve;
			});
			writeChunk({ content: "確定末尾。" }, null);
			writeChunk({}, "stop");
			response.end("data: [DONE]\n\n");
			return;
		}
		writeChunk({ role: "assistant", content: `返答:${userText}` }, null);
		writeChunk({}, "stop");
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) =>
		modelServer.listen(0, "127.0.0.1", resolve),
	);
	cleanup.push(() => {
		modelServer.closeAllConnections();
		return new Promise<void>((resolve) => modelServer.close(() => resolve()));
	});

	const modelUrl = `http://127.0.0.1:${portOf(modelServer)}/v1`;
	Object.assign(process.env, {
		SINCRO_AGENT_ADMIN_TOKEN: adminToken,
		SINCRO_AGENT_LLM_URL: modelUrl,
		SINCRO_AGENT_LLM_MODEL: "test",
		SINCRO_AGENT_DB_URL: `file:${join(directory, "family-int.db")}`,
		SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET: "512",
		MASTRA_TELEMETRY_DISABLED: "true",
		MASTRA_MODEL_ROUTER_DISABLE_NETWORK: "true",
	});

	const { mastra, familyMemory } = await import("../application.js");
	cleanup.push(() => mastra.shutdown());

	// 家族記憶データを準備する。
	await familyMemory.upsertMember({
		userId: "user-taro",
		displayName: "太郎",
		nickname: "たろちゃん",
		relationship: "長男",
		role: "admin",
	});
	await familyMemory.upsertMember({
		userId: "user-hanako",
		displayName: "花子",
		nickname: "おかあさん",
		relationship: "母",
		role: "member",
	});
	await familyMemory.upsertMember({
		userId: "guest-01",
		displayName: "guest-01",
		role: "guest",
	});
	await familyMemory.createMemberMemory({
		userId: "guest-01",
		category: "fact",
		content: "ゲストの非公開記憶",
		importance: 5,
	});
	await familyMemory.createMemberMemory({
		userId: "user-taro",
		category: "preference",
		content: "太郎は抹茶プリンが大好き",
		importance: 5,
	});
	await familyMemory.createMemberMemory({
		userId: "user-hanako",
		category: "preference",
		content: "花子はクラシック音楽が好き",
		importance: 5,
	});
	await familyMemory.createSharedMemory({
		category: "event",
		content: "来月は家族で温泉旅行へ行く",
		importance: 5,
	});
	await familyMemory.createSelfNote({
		content: "相手の趣味に触れると会話が弾む",
		importance: 4,
	});
	await familyMemory.createEpisode({
		sessionId: "past-1",
		speakerUserId: "user-taro",
		occurredAt: "2026-12-20T08:00:00.000Z",
		summary: "京都の抹茶カフェで盛り上がった思い出",
		keywords: "京都 抹茶",
	});

	const serverConfig = mastra.getServer();
	assert(serverConfig);
	Object.assign(serverConfig, {
		port: 0,
		host: "127.0.0.1",
		handleShutdownSignals: false,
	});
	const server = await createNodeServer(mastra);
	cleanup.push(() => {
		if ("closeAllConnections" in server) server.closeAllConnections();
		return new Promise<void>((resolve) => server.close(() => resolve()));
	});
	if (!server.listening) await once(server, "listening");

	const base = `http://127.0.0.1:${portOf(server)}/api`;
	const authHeaders = {
		authorization: `Bearer ${adminToken}`,
		"content-type": "application/json",
	};
	const familyUrl = `${base}/agents/sincromisor-family/stream`;
	const specialistUrl = `${base}/agents/sincromisor-character/stream`;
	const commitUrl = `${base}/sincro/speculative/commit`;
	const discardUrl = `${base}/sincro/speculative/discard`;

	const makeBody = (content: string, sessionId: string) =>
		JSON.stringify({
			messages: [{ role: "user", content }],
			memory: {
				thread: `sincromisor:${sessionId}`,
				resource: "sincromisor-local",
			},
		});

	// 構造化ログの検査用に logger.info を捕捉する。
	const logger = mastra.getLogger();
	const originalInfo = logger.info;
	const infoLogs: unknown[][] = [];
	logger.info = (...args: unknown[]) => {
		infoLogs.push(args);
	};
	cleanup.push(async () => {
		logger.info = originalInfo;
	});

	// 1. 太郎として家族エージェントへ通常会話 -> 記憶注入・ツールなし・確定キュー追記
	const resTaro = await fetch(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
			"x-sincro-speaker-name": encodeURIComponent("太郎"),
		},
		body: makeBody("京都の話覚えてる？", "fam-1"),
	});
	assert.equal(resTaro.status, 200);
	assert((await resTaro.text()).includes("返答:京都の話覚えてる？"));

	const taroSystem = JSON.stringify(
		llmRequests[0].messages.filter((m) => m.role === "system"),
	);
	assert(taroSystem.includes("たろちゃん"));
	assert(taroSystem.includes("太郎は抹茶プリンが大好き"));
	assert(taroSystem.includes("来月は家族で温泉旅行へ行く"));
	assert(taroSystem.includes("おかあさん"));
	assert(taroSystem.includes("相手の趣味に触れると会話が弾む"));
	assert(taroSystem.includes("京都の抹茶カフェで盛り上がった思い出"));
	assert(!taroSystem.includes("花子はクラシック音楽が好き"));
	assert.equal(llmRequests[0].tools, undefined);

	// 2. 花子へ話者切替 -> 花子のプロフィール・記憶へ切り替わる
	const resHanako = await fetch(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-hanako",
		},
		body: makeBody("音楽の話しよう", "fam-2"),
	});
	assert.equal(resHanako.status, 200);
	await resHanako.text();
	const hanakoSystem = JSON.stringify(
		llmRequests[1].messages.filter((m) => m.role === "system"),
	);
	assert(hanakoSystem.includes("花子はクラシック音楽が好き"));
	assert(!hanakoSystem.includes("太郎は抹茶プリンが大好き"));
	assert(hanakoSystem.includes("来月は家族で温泉旅行へ行く"));

	// 3. ゲストロール -> 共有記憶のみ注入、確定後もキューへ書き込まない
	const resGuest = await fetch(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "guest-01",
			"x-sincro-speaker-name": encodeURIComponent("お友達"),
		},
		body: makeBody("こんにちは", "fam-guest"),
	});
	assert.equal(resGuest.status, 200);
	await resGuest.text();
	const guestSystem = JSON.stringify(
		llmRequests[2].messages.filter((m) => m.role === "system"),
	);
	assert(guestSystem.includes("お友達（ゲスト）"));
	assert(guestSystem.includes("来月は家族で温泉旅行へ行く"));
	assert(!guestSystem.includes("ゲストの非公開記憶"));
	assert(!guestSystem.includes("太郎は抹茶プリンが大好き"));
	assert(!guestSystem.includes("花子はクラシック音楽が好き"));

	// 4. 投機 discard・自動破棄・HTTP 切断ではキューへ混入しない
	const specDiscard = await fetch(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
			"x-sincro-speculative-id": "fam-spec:1",
		},
		body: makeBody("破棄する投機", "fam-spec"),
	});
	assert.equal(specDiscard.status, 200);
	await specDiscard.text();
	await fetch(discardUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({
			session_id: "fam-spec",
			speculative_id: "fam-spec:1",
		}),
	});

	// 自動破棄される投機（commit/discard せずに次の要求を投入）
	const specAutoDrop = await fetch(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
			"x-sincro-speculative-id": "fam-spec:2",
		},
		body: makeBody("自動破棄される投機", "fam-spec"),
	});
	assert.equal(specAutoDrop.status, 200);
	await specAutoDrop.text();

	// 完了後 commit する投機（1回だけキュー追記される）
	const specCommit = await fetch(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
			"x-sincro-speculative-id": "fam-spec:3",
		},
		body: makeBody("完了後投機コミット", "fam-spec"),
	});
	assert.equal(specCommit.status, 200);
	await specCommit.text();
	const commitDone = await fetch(commitUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({
			session_id: "fam-spec",
			speculative_id: "fam-spec:3",
		}),
	});
	assert.deepEqual(await commitDone.json(), {
		committed: true,
		pending: false,
	});
	// 再コミットで重複追記されないこと。
	const commitAgain = await fetch(commitUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({
			session_id: "fam-spec",
			speculative_id: "fam-spec:3",
		}),
	});
	assert.deepEqual(await commitAgain.json(), {
		committed: false,
		pending: false,
	});

	// 進行中投機 commit
	const slowBody = makeBody("進行中投機コミット", "fam-spec");
	const slowReq = request(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
			"x-sincro-speculative-id": "fam-spec:4",
			"content-length": Buffer.byteLength(slowBody),
		},
	});
	const slowResPromise = once(slowReq, "response");
	slowReq.end(slowBody);
	const [slowRes] = await slowResPromise;
	assert.equal(slowRes.statusCode, 200);
	slowRes.resume();
	await slowStarted;
	await delay(30);
	const commitPending = await fetch(commitUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({
			session_id: "fam-spec",
			speculative_id: "fam-spec:4",
		}),
	});
	assert.deepEqual(await commitPending.json(), {
		committed: true,
		pending: true,
	});
	releaseSlow?.();
	await once(slowRes, "end");

	// HTTP 切断（発話取消）
	const abortBody = makeBody("切断される発話", "fam-abort");
	const abortReq = request(familyUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
			"content-length": Buffer.byteLength(abortBody),
		},
	});
	abortReq.on("error", () => {});
	const abortResPromise = once(abortReq, "response");
	abortReq.end(abortBody);
	const [abortRes] = await abortResPromise;
	assert.equal(abortRes.statusCode, 200);
	abortRes.resume();
	await abortStarted;
	abortReq.destroy();
	await delay(50);

	// 5. 既存スペシャリスト（sincromisor-character）は家族記憶注入もキュー書き込みもしない
	const resSpec = await fetch(specialistUrl, {
		method: "POST",
		headers: authHeaders,
		body: makeBody("スペシャリストへの質問", "spec-only"),
	});
	assert.equal(resSpec.status, 200);
	await resSpec.text();
	const specialistSystem = JSON.stringify(
		llmRequests[llmRequests.length - 1].messages.filter(
			(m) => m.role === "system",
		),
	);
	assert(!specialistSystem.includes("長期記憶スナップショット"));
	assert(!specialistSystem.includes("来月は家族で温泉旅行へ行く"));

	// 6. family_consolidation_queue の厳密検証
	const queued = await familyMemory.listConsolidationQueue();
	assert.deepEqual(
		queued.map((item) => ({
			sessionId: item.sessionId,
			userId: item.userId,
			userText: item.userText,
			assistantText: item.assistantText,
			status: item.status,
		})),
		[
			{
				sessionId: "fam-1",
				userId: "user-taro",
				userText: "京都の話覚えてる？",
				assistantText: "返答:京都の話覚えてる？",
				status: "pending",
			},
			{
				sessionId: "fam-2",
				userId: "user-hanako",
				userText: "音楽の話しよう",
				assistantText: "返答:音楽の話しよう",
				status: "pending",
			},
			{
				sessionId: "fam-spec",
				userId: "user-taro",
				userText: "完了後投機コミット",
				assistantText: "返答:完了後投機コミット",
				status: "pending",
			},
			{
				sessionId: "fam-spec",
				userId: "user-taro",
				userText: "進行中投機コミット",
				assistantText: "先頭。確定末尾。",
				status: "pending",
			},
		],
	);

	// 7. Mastra Memory にスナップショット本文が混入・永続化されていないこと
	const memory = await mastra.getStorage()?.getStore("memory");
	assert(memory);
	const storedFam1 = await memory.listMessages({
		threadId: "sincromisor:fam-1",
		perPage: 50,
	});
	assert(
		!JSON.stringify(storedFam1.messages).includes("長期記憶スナップショット"),
	);
	assert(JSON.stringify(storedFam1.messages).includes("京都の話覚えてる？"));

	// 8. 構造化ログへ注入件数・推定トークン数・話者IDが出ており、本文と秘密が出ないこと
	const serializedLogs = JSON.stringify(infoLogs);
	assert(serializedLogs.includes('"event":"family_memory_inject"'));
	assert(serializedLogs.includes('"speaker_id":"user-taro"'));
	assert(serializedLogs.includes('"injected_count":'));
	assert(serializedLogs.includes('"estimated_tokens":'));
	assert(!serializedLogs.includes("抹茶プリン"));
	assert(!serializedLogs.includes("温泉旅行"));
	assert(!serializedLogs.includes("京都の話覚えてる？"));
	assert(!serializedLogs.includes(adminToken));
});
