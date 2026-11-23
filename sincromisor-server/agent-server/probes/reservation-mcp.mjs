/** 比較試験の架空予約を受け付け、引数と時刻を試験プロセス内だけに保持する。 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createTool } from "@mastra/core/tools";
import { MCPServer } from "@mastra/mcp";
import { z } from "zod";

const [host = "127.0.0.1", portArgument = "4312"] = process.argv.slice(2);
const port = z.coerce.number().int().min(1).max(65535).parse(portArgument);
const token = process.env.SINCRO_TRIAL_MCP_TOKEN;
if (!token || !/^[A-Za-z0-9_-]{32,}$/.test(token)) {
	throw new Error("Specify a fixture token of at least 32 ASCII characters");
}
const expectedAuth = Buffer.from(`Bearer ${token}`);
const instanceId = randomUUID();
const startedWallMs = Date.now();
const calls = [];

const mcp = new MCPServer({
	id: "asr-comparison",
	name: "会話比較用の試験室",
	version: "1",
	tools: {
		reserve_room: createTool({
			id: "reserve_room",
			description:
				"試験室を指定された曜日に予約する。「試験室」は予約できる部屋の正式名。",
			inputSchema: z.strictObject({
				room: z.literal("試験室"),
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
			execute: async ({ room, weekday }) => {
				calls.push({ wall_ms: Date.now(), room, weekday });
				return { reserved: true, room, weekday };
			},
		}),
	},
});

// MCPと採取側は同じ試験トークンを使う。履歴には処理を受けた引数だけが入る。
const server = createServer(async (request, response) => {
	const receivedAuth = Buffer.from(request.headers.authorization ?? "");
	if (
		receivedAuth.length !== expectedAuth.length ||
		!timingSafeEqual(receivedAuth, expectedAuth)
	) {
		response.writeHead(401).end();
		return;
	}
	if (request.method === "GET" && request.url === "/calls") {
		response
			.writeHead(200, {
				"Content-Type": "application/json",
				"Cache-Control": "no-store",
			})
			.end(
				JSON.stringify({
					instance_id: instanceId,
					started_wall_ms: startedWallMs,
					calls,
				}),
			);
		return;
	}
	if (request.url !== "/mcp") {
		response.writeHead(404).end();
		return;
	}
	try {
		await mcp.startHTTP({
			url: new URL("http://localhost/mcp"),
			httpPath: "/mcp",
			req: request,
			res: response,
		});
	} catch {
		// 例外本文には要求が含まれ得る。状態コードまたは接続終了で異常を知らせる。
		if (response.headersSent) response.destroy();
		else response.writeHead(500).end();
	}
});
server.listen(port, host);
await once(server, "listening");
process.stdout.write("Reservation MCP ready\n");

// 待受とMCP接続を所有するプロセスが、試験終了のシグナルで両方を回収する。
async function stop() {
	const closed = once(server, "close");
	server.close();
	await mcp.close();
	server.closeAllConnections();
	await closed;
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
