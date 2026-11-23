/** 試験用の空の保存領域に、架空の予約ツールだけを選んだ会話設定を公開する。 */
import assert from "node:assert/strict";
import { characterInstructions } from "../src/mastra/prompts/character.ts";

const [agentOrigin, modelEndpoint] = process.argv.slice(2);
const token = process.env.SINCRO_AGENT_ADMIN_TOKEN;
assert(
	agentOrigin && modelEndpoint && token?.length >= 32,
	"Specify the fixture AgentServer origin, llama-server URL, and fixture admin token",
);
const origin = new URL(agentOrigin);
assert(
	["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) &&
		["http:", "https:"].includes(origin.protocol) &&
		!origin.username &&
		!origin.password &&
		!origin.search &&
		!origin.hash &&
		origin.pathname === "/",
	"Publish the fixture only through a loopback AgentServer origin",
);
const model = new URL(modelEndpoint);
assert(
	["http:", "https:"].includes(model.protocol) &&
		!model.username &&
		!model.password &&
		!model.search &&
		!model.hash &&
		model.pathname === "/v1",
	"Specify the fixture llama-server /v1 URL without credentials",
);

// 新規作成でのみ公開する。既存の公開設定があれば、標準APIが409を返す。
const result = await fetch(new URL("/api/stored/agents", origin), {
	method: "POST",
	headers: {
		Authorization: `Bearer ${token}`,
		"Content-Type": "application/json",
	},
	body: JSON.stringify({
		id: "sincromisor-character",
		name: "Sincromisorのキャラクター",
		instructions: `${characterInstructions}
試験室は部屋の正式名です。利用者が試験室の予約を頼み、曜日を指定したら、最後に指定した曜日で probe_reserve_room を一度呼び出してください。ツール結果を得てから予約が成立したことを伝えてください。予約した曜日を尋ねられた場合は会話履歴から答えてください。一般の質問には直接答えてください。`,
		model: {
			provider: "llama-server",
			name: "gemma-4-E2B-it",
			url: model.href,
		},
		tools: { probe_reserve_room: {} },
		autoPublish: true,
	}),
	signal: AbortSignal.timeout(30_000),
});
// 応答本文には保存済み設定が含まれるため、失敗時も状態コードだけを表示する。
assert(
	result.ok,
	`Publishing the fixture agent failed (HTTP ${result.status})`,
);
await result.body?.cancel();
process.stdout.write("Reservation fixture published\n");
