/** 会話と記憶統合の両方で、実際に送った認証と公開ストリームへの失敗伝播を確認する。 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { readConfig, resolveMemoryLlmConfig } from "../config.js";
import { createConsolidationLlmClient } from "../familyMemory/consolidationLlmClient.js";

const token = "test-only-token-with-at-least-32-characters";
const key = "private-conversation-key";

test("専用URLには会話キーを転送せず、共用時は専用キーを優先する", async (t) => {
	const headers: (string | undefined)[] = [];
	const server = createServer((req, res) => {
		headers.push(req.headers.authorization);
		res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.close();
	});
	const address = server.address();
	assert(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}/v1`;
	for (const [memoryUrl, memoryKey] of [
		["", ""],
		[url, ""],
		[url + "/other", ""],
		["", "dedicated"],
	]) {
		const config = readConfig({
			SINCRO_AGENT_ADMIN_TOKEN: token,
			SINCRO_AGENT_LLM_MODEL: "test",
			SINCRO_AGENT_LLM_URL: url,
			SINCRO_AGENT_LLM_API_KEY: key,
			SINCRO_AGENT_MEMORY_LLM_URL: memoryUrl,
			SINCRO_AGENT_MEMORY_LLM_API_KEY: memoryKey,
		});
		await createConsolidationLlmClient(
			resolveMemoryLlmConfig(config),
		).generatePatch({ messages: [] });
	}
	assert.deepEqual(headers, [
		`Bearer ${key}`,
		undefined,
		undefined,
		"Bearer dedicated",
	]);
});

test("外部APIの認証と失敗分類を確認し、エラー本文をストリームへ出さない", async (t) => {
	let status = 401;
	const requests: unknown[] = [];
	const server = createServer((req, res) => {
		requests.push([req.url, req.headers.authorization]);
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(
			JSON.stringify({
				error: {
					message: `private-body ${key} http://127.0.0.1`,
					type: "invalid_request_error",
				},
			}),
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.close();
	});
	const address = server.address();
	assert(address && typeof address !== "string");
	Object.assign(process.env, {
		SINCRO_AGENT_ADMIN_TOKEN: token,
		SINCRO_LLM_ENGINE: "external",
		SINCRO_AGENT_LLM_MODEL: "test",
		SINCRO_AGENT_LLM_URL: `http://127.0.0.1:${address.port}/v1`,
		SINCRO_AGENT_LLM_API_KEY: key,
		SINCRO_AGENT_DB_URL: "file::memory:",
		MASTRA_MODEL_ROUTER_DISABLE_NETWORK: "true",
	});
	const { mastra } = await import("../application.js");
	t.after(() => mastra.shutdown());
	const { createHonoServer } = await import("@mastra/deployer/server");
	const app = await createHonoServer(mastra, { tools: {} });
	const events: unknown[] = [];
	mastra.getLogger().error = (message, fields) => {
		events.push([message, fields]);
	};
	for (const [code, reason] of [
		[401, "permission_denied"],
		[403, "permission_denied"],
		[429, "rate_limited"],
		[503, "http_503"],
	] as const) {
		status = code;
		events.length = 0;
		const response = await app.request(
			"http://localhost/api/agents/sincromisor-character/stream",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({ messages: [{ role: "user", content: "確認" }] }),
			},
		);
		const body = await response.text();
		assert.deepEqual(requests.splice(0), [
			["/v1/chat/completions", `Bearer ${key}`],
		]);
		assert.match(body, /error/);
		assert.doesNotMatch(body + JSON.stringify(events), /private-|127\.0\.0\.1/);
		assert(JSON.stringify(events).includes(reason), JSON.stringify(events));
	}
});
