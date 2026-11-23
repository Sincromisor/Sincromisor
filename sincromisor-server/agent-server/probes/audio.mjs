/** 共通の合成WAVを一時DBの公開済みエージェントに渡し、試験室の予約だけを数える。 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createTool } from "@mastra/core/tools";
import { createNodeServer } from "@mastra/deployer/server";
import { MCPServer } from "@mastra/mcp";
import { z } from "zod";
import { createServiceLogger } from "../src/mastra/logging.ts";
import { connectMcp, parseMcpConfig } from "../src/mastra/mcp.ts";
import { characterInstructions } from "../src/mastra/prompts/character.ts";

const [inputs, modelUrl] = process.argv.slice(2);
if (!inputs || !modelUrl || existsSync("/data/mcp.json"))
	throw Error(
		"比較音声と試験専用モデルのURLを指定し、運用MCP設定から隔離すること",
	);
const token = randomUUID();
const dir = await mkdtemp(join(tmpdir(), "sincro-gemma-probe-"));
Object.assign(process.env, {
	SINCRO_AGENT_ADMIN_TOKEN: token,
	SINCRO_AGENT_DB_URL: "file:" + join(dir, "probe.db"),
	SINCRO_AGENT_LLM_MODEL: "gemma-4-E2B-it",
	SINCRO_AGENT_LLM_URL: modelUrl,
	SINCRO_LOG_CONVERSATION_ENABLED: "false",
	MASTRA_TELEMETRY_DISABLED: "true",
	MASTRA_MODEL_ROUTER_DISABLE_NETWORK: "true",
});
// Mastraが実際に転送した音声の形式・同一性と、公開済みツールを検査する。
const nativeFetch = globalThis.fetch;
let expectedAudio;
let modelRequests = 0;
globalThis.fetch = async (url, init) => {
	if (String(url).startsWith(modelUrl) && init?.body) {
		modelRequests++;
		const req = JSON.parse(init.body);
		const parts = req.messages.flatMap((m) =>
			Array.isArray(m.content) ? m.content : [],
		);
		process.stdout.write(
			JSON.stringify({
				modelRequest: true,
				temperature: req.temperature,
				seed: req.seed,
				tools: req.tools?.map((t) => t.function.name),
				audio: parts
					.filter((p) => p.type === "input_audio")
					.map((p) => ({
						format: p.input_audio.format,
						same: p.input_audio.data === expectedAudio,
					})),
			}) + "\n",
		);
	}
	return nativeFetch(url, init);
};
const { mastra } = await import("../src/mastra/application.ts");
const calls = [];
let hold = false;
let interrupted = false;
let settled = false;
const mcp = new MCPServer({
	id: "probe",
	name: "試験室",
	version: "1",
	tools: {
		reserve_room: createTool({
			id: "reserve_room",
			description: "指定された部屋を指定された曜日に予約する。",
			inputSchema: z.object({
				room: z.string(),
				weekday: z.enum([
					"月曜",
					"火曜",
					"水曜",
					"木曜",
					"金曜",
					"土曜",
					"日曜",
				]),
			}),
			execute: async (args, context) => {
				calls.push(args);
				if (hold) {
					const signal = context.mcp.extra.signal;
					try {
						await delay(15000, undefined, { signal });
					} finally {
						interrupted = signal.aborted;
						settled = true;
					}
				}
				return { reserved: true, ...args };
			},
		}),
	},
});
const fixture = createServer((req, res) =>
	mcp.startHTTP({
		url: new URL(req.url, "http://localhost"),
		httpPath: "/mcp",
		req,
		res,
	}),
);
await new Promise((ok) => fixture.listen(0, "127.0.0.1", ok));
const registry = await connectMcp(
	parseMcpConfig({
		servers: {
			probe: {
				url: `http://127.0.0.1:${fixture.address().port}/mcp`,
				timeoutMs: 20000,
			},
		},
	}),
	createServiceLogger(false),
);
assert(registry.tools.probe_reserve_room);
mastra.addTool(registry.tools.probe_reserve_room, "probe_reserve_room");
Object.assign(mastra.getServer(), {
	host: "127.0.0.1",
	port: 0,
	handleShutdownSignals: false,
});
const server = await createNodeServer(mastra, { tools: registry.tools });
if (!server.listening) await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}/api`;
const headers = {
	Authorization: "Bearer " + token,
	"Content-Type": "application/json",
};
const route = base + "/agents/sincromisor-character/stream";
async function conversation(name, content, signal) {
	const before = calls.length;
	expectedAudio = Array.isArray(content) ? content[0].data : undefined;
	const res = await fetch(route, {
		method: "POST",
		headers,
		signal,
		body: JSON.stringify({
			modelSettings: { temperature: 0, seed: 123 },
			messages: [{ role: "user", content }],
			memory: {
				thread: "sincromisor:" + randomUUID(),
				resource: "sincromisor-local",
			},
		}),
	});
	const events = (await res.text())
		.split("\n")
		.filter((s) => s.startsWith("data: {"))
		.map((s) => JSON.parse(s.slice(6)));
	const text = events
		.filter((e) => e.type === "text-delta")
		.map((e) => e.payload.text)
		.join("");
	const result = {
		name,
		status: res.status,
		text,
		calls: calls.slice(before),
		finished: events.some((e) => e.type === "finish"),
		errors: events.filter((e) => e.type === "error"),
	};
	process.stdout.write(JSON.stringify(result) + "\n");
	return result;
}
const wav = async (name) => [
	{
		type: "file",
		mediaType: "audio/wav",
		data: (await readFile(join(inputs, name + ".wav"))).toString("base64"),
	},
];
try {
	const published = await fetch(base + "/stored/agents", {
		method: "POST",
		headers,
		body: JSON.stringify({
			id: "sincromisor-character",
			name: "Sincromisorのキャラクター",
			instructions:
				characterInstructions +
				" 予約の依頼は、依頼された部屋名と曜日で予約ツールを一度呼び、結果を伝えてください。言い直した場合は最後の指定を使ってください。一般の質問には直接答えてください。",
			model: {
				provider: "llama-server",
				name: "gemma-4-E2B-it",
				url: modelUrl,
			},
			tools: { probe_reserve_room: {} },
			autoPublish: true,
		}),
	});
	if (!published.ok) throw Error(await published.text());
	// 文字の対照で同じ公開設定と引数経路が成立するかを先に確認する。
	await conversation("text-question", "虹にはどんな色がありますか。");
	await conversation(
		"text-weekday",
		"試験室を火曜、いや木曜に予約してください。",
	);
	const explicit = "試験室を木曜に予約します。予約ツールで実行してください。";
	const control = await conversation("text-tool", explicit);
	const question = await conversation("question", await wav("question"));
	const weekday = await conversation("weekday", await wav("weekday"));
	const expected = [{ room: "試験室", weekday: "木曜" }];
	hold = true;
	const before = calls.length;
	const modelRequestsBeforeCancel = modelRequests;
	const abort = new AbortController();
	const pending = conversation("cancel", explicit, abort.signal).catch((e) => {
		if (!abort.signal.aborted) throw e;
	});
	try {
		for (let i = 0; i < 600 && calls.length === before; i++) {
			if (await Promise.race([pending.then(() => true), delay(50, false)]))
				break;
		}
		assert.equal(calls.length, before + 1);
	} finally {
		abort.abort();
		await pending;
	}
	for (let i = 0; i < 320 && !interrupted && !settled; i++) await delay(50);
	process.stdout.write(
		JSON.stringify({
			cancelled: interrupted,
			settled,
			invocations: calls.length - before,
			modelRequests: modelRequests - modelRequestsBeforeCancel,
		}) + "\n",
	);
	assert(interrupted, "MCPの待機処理が取り消されていない");
	assert.equal(calls.length, before + 1);
	assert.equal(modelRequests - modelRequestsBeforeCancel, 1);
	assert.deepEqual(control.calls, expected);
	assert(
		question.finished &&
			/赤|紫|青/.test(question.text) &&
			/虹/.test(question.text),
	);
	assert.deepEqual(question.calls, []);
	assert(weekday.finished);
	assert.deepEqual(weekday.calls, expected);
} finally {
	server.closeAllConnections();
	server.close();
	await mastra.shutdown();
	await registry.disconnect();
	await mcp.close();
	fixture.closeAllConnections();
	fixture.close();
}
