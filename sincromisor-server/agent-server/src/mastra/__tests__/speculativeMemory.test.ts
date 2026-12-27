/** 投機的LLM生成のステージング保存・commit・discard・自動破棄がMastra Memoryを汚染しないことを検証する。 */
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

const adminToken = "test-only-token-with-at-least-32-characters";
const agentId = "sincromisor-character";

function portOf(server: Pick<Server, "address">): number {
	const address = server.address();
	assert(address && typeof address !== "string");
	return address.port;
}

test("投機的生成のcommit・discard・自動破棄・進行中採用でMastra Memoryが汚染されない", {
	timeout: 15_000,
}, async (t) => {
	assert(
		!existsSync("/data/mcp.json"),
		"Run without a deployment MCP configuration",
	);
	const cleanup: (() => Promise<unknown>)[] = [];
	t.after(async () => {
		for (const close of cleanup.reverse()) await close();
	});
	const directory = await mkdtemp(join(tmpdir(), "sincro-speculative-mem-"));
	cleanup.push(() => rm(directory, { recursive: true }));

	let releaseSlowStream: (() => void) | undefined;
	let slowStreamStarted: (() => void) | undefined;
	const slowStreamStartedPromise = new Promise<void>((resolve) => {
		slowStreamStarted = resolve;
	});

	const model = createServer(async (req, response) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const options = JSON.parse(body);
		const lastUser = options.messages.findLast(
			(m: { role: string }) => m.role === "user",
		).content as string;

		response.writeHead(200, { "Content-Type": "text/event-stream" });
		const writeChunk = (delta: Record<string, unknown>, finish: string | null) => {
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
		if (lastUser === "進行中採用の質問") {
			writeChunk({ role: "assistant", content: "先頭応答。" }, null);
			slowStreamStarted?.();
			await new Promise<void>((resolve) => {
				releaseSlowStream = resolve;
			});
			writeChunk({ content: "後半応答。" }, null);
			writeChunk({}, "stop");
			response.end("data: [DONE]\n\n");
			return;
		}
		writeChunk({ role: "assistant", content: `応答:${lastUser}` }, null);
		writeChunk({}, "stop");
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
	cleanup.push(() => {
		model.closeAllConnections();
		return new Promise<void>((resolve) => model.close(() => resolve()));
	});

	const modelUrl = `http://127.0.0.1:${portOf(model)}/v1`;
	Object.assign(process.env, {
		SINCRO_AGENT_ADMIN_TOKEN: adminToken,
		SINCRO_AGENT_LLM_URL: modelUrl,
		SINCRO_AGENT_LLM_MODEL: "test",
		SINCRO_AGENT_DB_URL: `file:${join(directory, "test.db")}`,
		MASTRA_TELEMETRY_DISABLED: "true",
		MASTRA_MODEL_ROUTER_DISABLE_NETWORK: "true",
	});
	const { mastra } = await import("../application.js");
	cleanup.push(() => mastra.shutdown());
	const config = mastra.getServer();
	assert(config);
	Object.assign(config, {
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
	const streamUrl = `${base}/agents/${agentId}/stream`;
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

	// 認証・ヘッダー整合検証（未認証401、接頭辞不一致・不正thread 400）。
	const unauth = await fetch(commitUrl, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ session_id: "s1", speculative_id: "s1:1" }),
	});
	assert.equal(unauth.status, 401);

	const badHeader = await fetch(streamUrl, {
		method: "POST",
		headers: { ...authHeaders, "x-sincro-speculative-id": "other:1" },
		body: makeBody("不正", "s1"),
	});
	assert.equal(badHeader.status, 400);

	// 1. 投機完了後の明示discardではDBへ一切保存されない。
	const spec1 = await fetch(streamUrl, {
		method: "POST",
		headers: { ...authHeaders, "x-sincro-speculative-id": "s1:1" },
		body: makeBody("破棄される投機", "s1"),
	});
	assert.equal(spec1.status, 200);
	assert((await spec1.text()).includes("応答:破棄される投機"));

	const disc1 = await fetch(discardUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({ session_id: "s1", speculative_id: "s1:1" }),
	});
	assert.equal(disc1.status, 200);
	assert.deepEqual(await disc1.json(), { discarded: true });

	// 2. 投機完了後にdiscardせず次の確定要求が到着した場合も自動破棄されDBへ混入しない。
	const spec2 = await fetch(streamUrl, {
		method: "POST",
		headers: { ...authHeaders, "x-sincro-speculative-id": "s1:2" },
		body: makeBody("自動破棄される投機", "s1"),
	});
	assert.equal(spec2.status, 200);
	await spec2.text();

	const normal = await fetch(streamUrl, {
		method: "POST",
		headers: authHeaders,
		body: makeBody("本命の確定発話", "s1"),
	});
	assert.equal(normal.status, 200);
	assert((await normal.text()).includes("応答:本命の確定発話"));

	// 3. 投機完了後にcommitすると1回だけDBへ永続化され、再commitは冪等にfalseを返す。
	const spec3 = await fetch(streamUrl, {
		method: "POST",
		headers: { ...authHeaders, "x-sincro-speculative-id": "s1:3" },
		body: makeBody("完了後採用の質問", "s1"),
	});
	assert.equal(spec3.status, 200);
	await spec3.text();

	const commit3 = await fetch(commitUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({ session_id: "s1", speculative_id: "s1:3" }),
	});
	assert.equal(commit3.status, 200);
	assert.deepEqual(await commit3.json(), { committed: true, pending: false });

	const commit3Again = await fetch(commitUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({ session_id: "s1", speculative_id: "s1:3" }),
	});
	assert.deepEqual(await commit3Again.json(), {
		committed: false,
		pending: false,
	});

	// 4. 進行中の投機要求へcommitを送るとpending=trueで即返り、正常終端時に永続化される。
	const slowBody = makeBody("進行中採用の質問", "s1");
	const slowReq = request(streamUrl, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speculative-id": "s1:4",
			"content-length": Buffer.byteLength(slowBody),
		},
	});
	const slowResponsePromise = once(slowReq, "response");
	slowReq.end(slowBody);
	const [slowRes] = await slowResponsePromise;
	assert.equal(slowRes.statusCode, 200);
	let slowText = "";
	slowRes.on("data", (chunk: Buffer) => {
		slowText += chunk.toString("utf8");
	});
	await slowStreamStartedPromise;
	await delay(30);

	const commit4 = await fetch(commitUrl, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({ session_id: "s1", speculative_id: "s1:4" }),
	});
	assert.equal(commit4.status, 200);
	assert.deepEqual(await commit4.json(), { committed: true, pending: true });

	releaseSlowStream?.();
	await once(slowRes, "end");
	assert(slowText.includes("後半応答。"));

	// Mastra Memory 全体を確認し、破棄された2件は含まれず、採用・確定の3件のみが保存されていること。
	const memory = await mastra.getStorage()?.getStore("memory");
	assert(memory);
	const stored = await memory.listMessages({
		threadId: "sincromisor:s1",
		perPage: 100,
	});
	const serialized = JSON.stringify(stored.messages);
	assert(!serialized.includes("破棄される投機"));
	assert(!serialized.includes("自動破棄される投機"));
	assert(serialized.includes("本命の確定発話"));
	assert(serialized.includes("完了後採用の質問"));
	assert(serialized.includes("進行中採用の質問"));
	assert(serialized.includes("後半応答。"));
});
