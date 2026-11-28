/** 一時DB・実Mastra・認証付き架空MCPを所有する比較専用の実行環境。 */
import assert from "node:assert/strict";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createTool } from "@mastra/core/tools";
import { createNodeServer } from "@mastra/deployer/server";
import { MCPServer } from "@mastra/mcp";
import { z } from "zod";
import { createServiceLogger } from "../src/mastra/logging.ts";
import { connectMcp, parseMcpConfig } from "../src/mastra/mcp.ts";
import { readEvents } from "./comparison-stream.mjs";

export class ComparisonRuntime {
	calls = [];
	requests = [];
	observations = [];
	closers = [];
	resourceId = "sincromisor-comparison";
	constructor(config, fixture) {
		this.config = config;
		this.fixture = fixture;
		this.token = randomUUID();
	}

	async start() {
		assert(!existsSync("/data/mcp.json"), "運用MCPから隔離すること");
		assert(!existsSync(join(this.config.output, "probe.db")), "新規DBが必要");
		Object.assign(process.env, {
			SINCRO_AGENT_ADMIN_TOKEN: this.token,
			SINCRO_AGENT_DB_URL: `file:${join(this.config.output, "probe.db")}`,
			SINCRO_AGENT_LLM_MODEL: this.config.model,
			SINCRO_AGENT_LLM_URL: `${this.config.origin}/v1`,
			SINCRO_LOG_CONVERSATION_ENABLED: "false",
			MASTRA_TELEMETRY_DISABLED: "true",
			MASTRA_MODEL_ROUTER_DISABLE_NETWORK: "true",
		});
		this.captureRequests();
		const { mastra } = await import("../src/mastra/application.ts");
		this.mastra = mastra;
		this.closers.push(() => mastra.shutdown());
		await this.connectTools();
		Object.assign(mastra.getServer(), {
			host: "127.0.0.1",
			port: 0,
			handleShutdownSignals: false,
		});
		this.server = await createNodeServer(mastra, { tools: this.tools });
		this.closers.push(() => {
			this.server.closeAllConnections();
			this.server.close();
		});
		if (!this.server.listening) await once(this.server, "listening");
		this.base = `http://127.0.0.1:${this.server.address().port}/api`;
		this.memory = await mastra.getAgent("sincromisor-character").getMemory();
		await this.publish();
	}

	/** SDKの既定値に依存させず、比較の生成条件を最終要求に固定して保存する。 */
	captureRequests() {
		const native = globalThis.fetch;
		this.nativeFetch = native;
		this.closers.push(() => {
			globalThis.fetch = native;
		});
		globalThis.fetch = async (url, init) => {
			if (String(url) !== `${this.config.origin}/v1/chat/completions`) {
				return native(url, init);
			}
			const originalBody = JSON.parse(init.body);
			const body = structuredClone(originalBody);
			Object.assign(body, this.fixture.generation, {
				parallel_tool_calls: false,
				chat_template_kwargs: { enable_thinking: false },
			});
			const record = {
				start: performance.now(),
				wall: Date.now(),
				originalBody,
				body,
			};
			this.requests.push(record);
			try {
				const response = await native(url, {
					...init,
					body: JSON.stringify(body),
				});
				this.observations.push(
					readEvents(response.clone(), record).catch(() => {}),
				);
				return response;
			} catch (error) {
				record.error = String(error);
				throw error;
			}
		};
	}

	createMcp() {
		const spec = this.fixture.tools[0].function;
		this.mcp = new MCPServer({
			id: "probe",
			name: "会話比較用の試験室",
			version: "1",
			tools: {
				reserve_room: createTool({
					id: "reserve_room",
					description: spec.description,
					inputSchema: z.fromJSONSchema(spec.parameters),
					execute: async (args, context) => {
						const call = { wall: Date.now(), at: performance.now(), args };
						this.calls.push(call);
						if (this.hold) {
							const signal = context.mcp.extra.signal;
							try {
								await delay(15000, undefined, { signal });
							} finally {
								this.cancelled = signal.aborted;
								this.settled = true;
							}
						}
						call.result = { ok: true, ...args };
						call.completed = performance.now();
						return call.result;
					},
				}),
			},
		});
		this.closers.push(() => this.mcp.close());
	}

	async listenMcp() {
		const expectedAuth = Buffer.from(`Bearer ${this.token}`);
		const fixture = createServer(async (req, res) => {
			const auth = Buffer.from(req.headers.authorization ?? "");
			if (
				auth.length !== expectedAuth.length ||
				!timingSafeEqual(auth, expectedAuth)
			) {
				res.writeHead(401).end();
				return;
			}
			try {
				await this.mcp.startHTTP({
					url: new URL(req.url, "http://localhost"),
					httpPath: "/mcp",
					req,
					res,
				});
			} catch {
				if (res.headersSent) res.destroy();
				else res.writeHead(500).end();
			}
		});
		this.closers.push(() => {
			fixture.closeAllConnections();
			fixture.close();
		});
		await new Promise((ok) => fixture.listen(0, "127.0.0.1", ok));
		return fixture;
	}

	async connectTools() {
		this.createMcp();
		const fixture = await this.listenMcp();
		const registry = await connectMcp(
			parseMcpConfig({
				servers: {
					probe: {
						url: `http://127.0.0.1:${fixture.address().port}/mcp`,
						timeoutMs: 20000,
						headers: { Authorization: `Bearer ${this.token}` },
					},
				},
			}),
			createServiceLogger(false),
		);
		this.closers.push(() => registry.disconnect());
		assert(registry.tools.probe_reserve_room);
		this.mastra.addTool(registry.tools.probe_reserve_room, "reserve_room");
		this.tools = { reserve_room: registry.tools.probe_reserve_room };
	}

	async post(path, body, signal) {
		return fetch(this.base + path, {
			method: "POST",
			signal,
			headers: {
				Authorization: `Bearer ${this.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		});
	}

	async publish() {
		const response = await this.post("/stored/agents", {
			id: "sincromisor-character",
			name: "比較用キャラクター",
			instructions: this.fixture.system,
			model: {
				provider: "llama-server",
				name: this.config.model,
				url: `${this.config.origin}/v1`,
			},
			tools: { reserve_room: {} },
			autoPublish: true,
		});
		assert(response.ok, await response.text());
	}

	async seed(history) {
		const threadId = `sincromisor:${randomUUID()}`;
		await this.memory.createThread({
			threadId,
			resourceId: this.resourceId,
			title: "独立比較",
		});
		await this.memory.saveMessages({
			messages: history.map((message, index) => ({
				id: randomUUID(),
				role: message.role,
				threadId,
				resourceId: this.resourceId,
				createdAt: new Date(Date.now() - 10000 + index),
				content: {
					format: 2,
					parts: [{ type: "text", text: message.content }],
				},
			})),
		});
		return threadId;
	}

	async snapshot(threadId) {
		await this.memory.settled({ threadId, resourceId: this.resourceId });
		return (
			await this.memory.recall({
				threadId,
				resourceId: this.resourceId,
				perPage: false,
			})
		).messages;
	}

	async turn(threadId, content, record, signal) {
		record.start = performance.now();
		record.wall = Date.now();
		const before = this.calls.length;
		const requestStart = this.requests.length;
		try {
			const response = await this.post(
				"/agents/sincromisor-character/stream",
				{
					modelSettings: { temperature: 0, seed: 123, maxOutputTokens: 256 },
					messages: [{ role: "user", content }],
					memory: { thread: threadId, resource: this.resourceId },
				},
				signal,
			);
			await readEvents(response, record);
			record.text = record.events
				.filter(({ event }) => event.type === "text-delta")
				.map(({ event }) => event.payload.text)
				.join("");
			record.finished = record.events.some(
				({ event }) => event.type === "finish",
			);
			record.errors = record.events.filter(
				({ event }) => event.type === "error",
			);
		} finally {
			await Promise.all(this.observations);
			record.calls = this.calls.slice(before);
			record.requests = this.requests.slice(requestStart);
		}
	}

	async close() {
		for (const close of this.closers.reverse()) await close();
	}
}
