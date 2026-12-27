/** 静的なモデル応答と試験MCPを使い、実HTTP切断が進行中の操作へ届くことを確かめる。 */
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
import { connectMcp, parseMcpConfig } from "../mcp.js";
import { startMcpFixture } from "./mcp-fixture.js";

const adminToken = "test-only-token-with-at-least-32-characters";
const agentId = "sincromisor-character";

function portOf(server: Pick<Server, "address">): number {
	const address = server.address();
	assert(address && typeof address !== "string");
	return address.port;
}

async function waitFor(check: () => boolean, message: string): Promise<void> {
	// MCPの要求上限より早い時点で、当該呼出しの開始・取消を待つ。
	const deadline = performance.now() + 2_000;
	while (!check()) {
		assert(performance.now() < deadline, message);
		await delay(10);
	}
}

test("標準HTTPストリームの切断が実行中のMCPを止める", {
	timeout: 12_000,
}, async (t) => {
	assert(
		!existsSync("/data/mcp.json"),
		"Run without a deployment MCP configuration",
	);
	const cleanup: (() => Promise<unknown>)[] = [];
	// 待受と実行を閉じてから接続・試験DBを片づける。
	t.after(async () => {
		for (const close of cleanup.reverse()) await close();
	});
	const directory = await mkdtemp(join(tmpdir(), "sincro-stream-disconnect-"));
	cleanup.push(() => rm(directory, { recursive: true }));
	const fixture = await startMcpFixture();
	cleanup.push(() => fixture.close());
	const modelCalls: string[] = [];
	const model = createServer(async (req, response) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const options = JSON.parse(body);
		const command = options.messages.findLast(
			(m: { role: string }) => m.role === "user",
		).content;
		const toolResult = options.messages.some(
			(m: { role: string }) => m.role === "tool",
		);
		modelCalls.push(command);
		if (command === "通常確認")
			assert(
				!options.messages.some(
					(m: { role: string; content: unknown }) =>
						m.role === "user" && m.content === "取消確認",
				),
			);
		const name = command === "取消確認" ? "test_wait" : "test_get_secret_word";
		const first = toolResult
			? { role: "assistant", content: "確認完了" }
			: {
					role: "assistant",
					...(command === "取消確認" ? { content: "中断された途中応答" } : {}),
					tool_calls: [
						{
							index: 0,
							id: "call_test",
							type: "function",
							function: { name, arguments: "{}" },
						},
					],
				};
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		for (const [delta, finish_reason] of [
			[first, null],
			[{}, toolResult ? "stop" : "tool_calls"],
		]) {
			const chunk = {
				id: "test",
				object: "chat.completion.chunk",
				created: 0,
				model: "test",
				choices: [{ index: 0, delta, finish_reason }],
			};
			response.write(`data: ${JSON.stringify(chunk)}\n\n`);
		}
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
	const registry = await connectMcp(
		parseMcpConfig({
			servers: {
				test: {
					url: fixture.url,
					headers: { Authorization: "Bearer fixture-mcp-token" },
				},
			},
		}),
	);
	cleanup.push(() => registry.disconnect());
	for (const [name, tool] of Object.entries(registry.tools))
		mastra.addTool(tool, name);
	const config = mastra.getServer();
	assert(config);
	Object.assign(config, {
		port: 0,
		host: "127.0.0.1",
		handleShutdownSignals: false,
	});
	const server = await createNodeServer(mastra, { tools: registry.tools });
	cleanup.push(() => {
		if ("closeAllConnections" in server) server.closeAllConnections();
		return new Promise<void>((resolve) => server.close(() => resolve()));
	});
	if (!server.listening) await once(server, "listening");
	const base = `http://127.0.0.1:${portOf(server)}/api`;
	const headers = {
		authorization: `Bearer ${adminToken}`,
		"content-type": "application/json",
	};
	const published = await fetch(`${base}/stored/agents`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			id: agentId,
			name: "取消確認",
			instructions: "呼び出されたツールの結果を答える。",
			model: { provider: "llama-server", name: "test", url: modelUrl },
			tools: { test_wait: {}, test_get_secret_word: {} },
			autoPublish: true,
		}),
	});
	assert(published.ok, `Publishing failed (HTTP ${published.status})`);
	await published.body?.cancel();
	const streamUrl = `${base}/agents/${agentId}/stream`;
	const payload = (content: string, thread: string) =>
		JSON.stringify({
			messages: [{ role: "user", content }],
			memory: {
				thread: `sincromisor:${thread}`,
				resource: "sincromisor-local",
			},
		});
	const body = payload("取消確認", "abort");
	const client = request(streamUrl, {
		method: "POST",
		headers: { ...headers, "content-length": Buffer.byteLength(body) },
	});
	client.on("error", () => {});
	const received = once(client, "response");
	const closed = new Promise<void>((resolve) => client.once("close", resolve));
	client.end(body);
	try {
		const [response] = await received;
		assert.equal(response.statusCode, 200);
		response.resume();
		await waitFor(() => fixture.calls.length === 1, "MCP tool did not start");
		assert.deepEqual(fixture.calls, ["wait"]);
		assert.equal(fixture.cancelled, 0);
		client.destroy();
		await closed;
		await waitFor(
			() => fixture.cancelled === 1,
			"MCP did not observe the HTTP disconnect",
		);
	} finally {
		client.destroy();
	}
	const normal = await fetch(streamUrl, {
		method: "POST",
		headers,
		body: payload("通常確認", "abort"),
	});
	assert.equal(normal.status, 200);
	const events = await normal.text();
	assert(events.includes('"type":"finish"'));
	assert(events.includes("確認完了"));
	assert.deepEqual(fixture.calls, ["wait", "get_secret_word"]);
	assert.deepEqual(modelCalls, ["取消確認", "通常確認", "通常確認"]);
	const memory = await mastra.getStorage()?.getStore("memory");
	assert(memory);
	const stored = await memory.listMessages({
		threadId: "sincromisor:abort",
		perPage: 100,
	});
	assert(!JSON.stringify(stored.messages).includes("取消確認"));
	assert(!JSON.stringify(stored.messages).includes("中断された途中応答"));
	assert(JSON.stringify(stored.messages).includes("通常確認"));
	assert(JSON.stringify(stored.messages).includes("確認完了"));
});
