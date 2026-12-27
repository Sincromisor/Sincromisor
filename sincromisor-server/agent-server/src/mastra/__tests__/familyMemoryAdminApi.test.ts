/**
 * 管理者向け家族記憶メンテナンス HTTP API の単体・実 HTTP 結合・監査ログ検証を行う。
 *
 * 1. 直接ハンドラ呼び出しによる認可（401 / 将来 Passkey 向け 403）・入力検証（400）・対象不在（404）・
 *    メソッド不正（405）・4層記憶とメンバーの CRUD・検索・ページング検証
 * 2. 実 Pino ロガー出力（`conversationEnabled=true` を含む）で操作メタデータのみが記録され、
 *    記憶本文・メンバー本文・検索語・認証トークンが一切出力されないことの検証
 * 3. 実 HTTP サーバー（`createNodeServer(mastra)`）経由で編集・削除した結果が、
 *    次回の `sincromisor-family` プロンプト注入および FTS5 検索へ即座に反映されることの検証
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SimpleAuth } from "@mastra/core/server";
import { createNodeServer } from "@mastra/deployer/server";
import { z } from "zod";
import {
	createSimpleAuthAdminAuthorizer,
	type FamilyMemoryAdminAuthorizer,
} from "../familyMemory/adminAuth.js";
import { handleFamilyMemoryAdminRequest } from "../familyMemory/adminRoutes.js";
import { MAX_ADMIN_BODY_BYTES } from "../familyMemory/adminSchemas.js";
import { createFamilyMemoryRepository } from "../familyMemory/repository.js";

const ADMIN_TOKEN = "admin-test-token-with-at-least-32-characters";
const BASE_URL = "http://127.0.0.1:4111/api/sincro/family-memory";

const llmRequestSchema = z.object({
	messages: z.array(
		z.object({
			role: z.string(),
			content: z.unknown(),
		}),
	),
});

function portOf(server: Pick<Server, "address">): number {
	const address = server.address();
	assert(address && typeof address !== "string");
	return address.port;
}

function makeAuthRequest(
	path: string,
	init: {
		method?: string;
		token?: string;
		body?: string;
		headers?: Record<string, string>;
	} = {},
): Request {
	const headers: Record<string, string> = {
		...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
		...(init.body !== undefined ? { "content-type": "application/json" } : {}),
		...init.headers,
	};
	return new Request(`${BASE_URL}${path}`, {
		method: init.method ?? "GET",
		headers,
		...(init.body !== undefined ? { body: init.body } : {}),
	});
}

test("直接ハンドラ: 認可保護（401 / 将来Passkey向け403）と全エラー境界（400 / 404 / 405）を検証する", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "sincro-admin-unit-"));
	const repository = createFamilyMemoryRepository({
		url: `file:${join(directory, "admin-unit.db")}`,
	});
	t.after(async () => {
		await repository.close();
		await rm(directory, { recursive: true, force: true });
	});
	await repository.initialize();

	const auth = new SimpleAuth({
		tokens: {
			[ADMIN_TOKEN]: { id: "local-admin", name: "ローカル管理者" },
		},
	});
	const deps = {
		repository,
		authorize: createSimpleAuthAdminAuthorizer(auth),
	};

	// 1. 認証なし・不正トークンは全エンドポイントで HTTP 401
	const protectedCalls: Request[] = [
		makeAuthRequest("/items"),
		makeAuthRequest("/items", {
			method: "POST",
			body: JSON.stringify({
				kind: "shared",
				category: "fact",
				content: "未認証テスト",
				importance: 3,
			}),
		}),
		makeAuthRequest("/items/item-1", {
			method: "PATCH",
			body: JSON.stringify({ content: "更新" }),
		}),
		makeAuthRequest("/items/item-1", { method: "DELETE" }),
		makeAuthRequest("/members"),
		makeAuthRequest("/members/user-1", {
			method: "PUT",
			body: JSON.stringify({ display_name: "太郎" }),
		}),
		makeAuthRequest("/members/user-1", { method: "DELETE" }),
		makeAuthRequest("/items", {
			token: "wrong-token-value-12345678901234567890",
		}),
	];
	for (const req of protectedCalls) {
		const res = await handleFamilyMemoryAdminRequest(req, deps);
		assert.equal(res.status, 401);
	}

	// 2. 将来の Passkey ロール差し替え境界（非 admin を 403 Forbidden で拒否）
	const nonAdminAuthorizer: FamilyMemoryAdminAuthorizer = async () => ({
		authorized: false,
		status: 403,
		reason: "forbidden",
	});
	const forbiddenRes = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/items", { token: ADMIN_TOKEN }),
		{ repository, authorize: nonAdminAuthorizer },
	);
	assert.equal(forbiddenRes.status, 403);
	assert.deepEqual(await forbiddenRes.json(), { error: "Forbidden" });

	// 3. 入力検証（400）: 不正 JSON、サイズ超過、必須欠落、未知キー、不正 ID、不正クエリ
	const badRequests: Request[] = [
		makeAuthRequest("/items", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: "{not-json",
		}),
		makeAuthRequest("/items", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				kind: "shared",
				category: "fact",
				content: "あ".repeat(MAX_ADMIN_BODY_BYTES),
				importance: 3,
			}),
		}),
		makeAuthRequest("/items", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ kind: "shared", category: "fact" }),
		}),
		makeAuthRequest("/items", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				kind: "shared",
				category: "fact",
				content: "重要度範囲外",
				importance: 6,
			}),
		}),
		makeAuthRequest("/items", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				kind: "shared",
				category: "fact",
				content: "余分なキー",
				importance: 3,
				extra: true,
			}),
		}),
		makeAuthRequest("/items/bad%20id", {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		makeAuthRequest("/items/%ZZ", {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		makeAuthRequest("/items/valid-id", {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({}),
		}),
		makeAuthRequest("/items?limit=101", { token: ADMIN_TOKEN }),
		makeAuthRequest("/items?offset=-1", { token: ADMIN_TOKEN }),
		makeAuthRequest("/items?unknown=1", { token: ADMIN_TOKEN }),
		makeAuthRequest("/members/bad%20user", {
			method: "PUT",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ display_name: "花子" }),
		}),
		makeAuthRequest("/members/user-1", {
			method: "PUT",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ display_name: "   " }),
		}),
	];
	for (const req of badRequests) {
		const res = await handleFamilyMemoryAdminRequest(req, deps);
		assert.equal(res.status, 400, `Expected 400 for ${req.method} ${req.url}`);
	}

	// 4. 対象不在（404）とメソッド不正（405）
	const notFoundRequests: Request[] = [
		makeAuthRequest("/items/missing-id", {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ content: "更新" }),
		}),
		makeAuthRequest("/items/missing-id", {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		makeAuthRequest("/members/missing-user", {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		makeAuthRequest("/items", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				kind: "member",
				user_id: "unregistered-user",
				category: "preference",
				content: "未登録メンバー記憶",
				importance: 4,
			}),
		}),
		makeAuthRequest("/unknown/route", { token: ADMIN_TOKEN }),
	];
	for (const req of notFoundRequests) {
		const res = await handleFamilyMemoryAdminRequest(req, deps);
		assert.equal(res.status, 404, `Expected 404 for ${req.method} ${req.url}`);
	}

	const methodNotAllowedRes = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/members", {
			method: "POST",
			token: ADMIN_TOKEN,
			body: JSON.stringify({}),
		}),
		deps,
	);
	assert.equal(methodNotAllowedRes.status, 405);
});

test("直接ハンドラ: 4層記憶とメンバーのCRUD・FTS5検索・ページング・種別整合検証", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "sincro-admin-crud-"));
	const repository = createFamilyMemoryRepository({
		url: `file:${join(directory, "admin-crud.db")}`,
	});
	t.after(async () => {
		await repository.close();
		await rm(directory, { recursive: true, force: true });
	});
	await repository.initialize();

	const auth = new SimpleAuth({
		tokens: {
			[ADMIN_TOKEN]: { id: "local-admin", name: "ローカル管理者" },
		},
	});
	const deps = {
		repository,
		authorize: createSimpleAuthAdminAuthorizer(auth),
	};

	// メンバー登録（201）と更新（200）
	const putCreate = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/members/user-taro", {
			method: "PUT",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				display_name: "太郎",
				nickname: "たろちゃん",
				relationship: "長男",
				role: "admin",
			}),
		}),
		deps,
	);
	assert.equal(putCreate.status, 201);

	const putUpdate = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/members/user-taro", {
			method: "PUT",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				display_name: "太郎",
				nickname: "たろうくん",
				relationship: "長男",
				role: "admin",
			}),
		}),
		deps,
	);
	assert.equal(putUpdate.status, 200);
	const updatedMember = z
		.object({ member: z.object({ nickname: z.string() }) })
		.parse(await putUpdate.json());
	assert.equal(updatedMember.member.nickname, "たろうくん");

	const listMembers = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/members?limit=10&offset=0", { token: ADMIN_TOKEN }),
		deps,
	);
	assert.equal(listMembers.status, 200);
	const listMembersBody = z
		.object({
			members: z.array(z.object({ user_id: z.string(), nickname: z.string() })),
			total: z.number(),
		})
		.parse(await listMembers.json());
	assert.equal(listMembersBody.total, 1);
	assert.equal(listMembersBody.members[0].user_id, "user-taro");
	assert.equal(listMembersBody.members[0].nickname, "たろうくん");

	// 4種すべての記憶を作成
	const createdIds: Record<string, string> = {};
	const payloads = [
		{
			kind: "shared",
			category: "rule",
			content: "日曜の朝はみんなでパンを食べる",
			importance: 4,
		},
		{
			kind: "member",
			user_id: "user-taro",
			category: "preference",
			content: "太郎は宇治抹茶パフェが好き",
			importance: 5,
		},
		{
			kind: "episode",
			speaker_user_id: "user-taro",
			occurred_at: "2026-12-25T10:00:00.000Z",
			summary: "クリスマスに家族でケーキを作った",
			keywords: "クリスマス ケーキ",
		},
		{
			kind: "self_note",
			content: "ゆっくり相槌を打つと安心してもらえる",
			importance: 3,
		},
	] as const;

	for (const payload of payloads) {
		const res = await handleFamilyMemoryAdminRequest(
			makeAuthRequest("/items", {
				method: "POST",
				token: ADMIN_TOKEN,
				body: JSON.stringify(payload),
			}),
			deps,
		);
		assert.equal(res.status, 201);
		const parsed = z
			.object({ item: z.object({ id: z.string(), kind: z.string() }) })
			.parse(await res.json());
		createdIds[parsed.item.kind] = parsed.item.id;
	}

	// 一覧（ページング・種別・カテゴリ・user_id・FTS5 検索）
	const listAll = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/items?limit=2&offset=0", { token: ADMIN_TOKEN }),
		deps,
	);
	assert.equal(listAll.status, 200);
	const listAllBody = z
		.object({
			items: z.array(z.object({ id: z.string() })),
			total: z.number(),
			limit: z.number(),
			offset: z.number(),
		})
		.parse(await listAll.json());
	assert.equal(listAllBody.total, 4);
	assert.equal(listAllBody.items.length, 2);

	const searchMatch = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(
			`/items?query=${encodeURIComponent("抹茶パフェ")}&user_id=user-taro`,
			{ token: ADMIN_TOKEN },
		),
		deps,
	);
	assert.equal(searchMatch.status, 200);
	const searchBody = z
		.object({ items: z.array(z.object({ id: z.string(), kind: z.string() })) })
		.parse(await searchMatch.json());
	assert.deepEqual(
		searchBody.items.map((item) => item.id),
		[createdIds.member],
	);

	// 種別と不整合な PATCH フィールドは 400
	const badPatch = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.shared}`, {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ summary: "エピソード用項目" }),
		}),
		deps,
	);
	assert.equal(badPatch.status, 400);

	// PATCH 後の FTS5 即時反映（共有・メンバー・エピソード・自己成長メモ）
	const patchShared = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.shared}`, {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ importance: 5, category: "habit" }),
		}),
		deps,
	);
	assert.equal(patchShared.status, 200);

	const patchMemberMem = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.member}`, {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({ content: "太郎は宇治抹茶パフェとほうじ茶が好き" }),
		}),
		deps,
	);
	assert.equal(patchMemberMem.status, 200);

	const patchSelfNote = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.self_note}`, {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				content: "穏やかな相槌で安心して話してもらえる",
				importance: 4,
			}),
		}),
		deps,
	);
	assert.equal(patchSelfNote.status, 200);

	const patchEpisode = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.episode}`, {
			method: "PATCH",
			token: ADMIN_TOKEN,
			body: JSON.stringify({
				summary: "大晦日に年越しそばを一緒に食べた",
				keywords: "大晦日 そば",
			}),
		}),
		deps,
	);
	assert.equal(patchEpisode.status, 200);

	const deleteSelfNote = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.self_note}?kind=self_note`, {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(deleteSelfNote.status, 200);

	const oldSearch = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items?query=${encodeURIComponent("ケーキ")}`, {
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(
		z.object({ items: z.array(z.unknown()) }).parse(await oldSearch.json())
			.items.length,
		0,
	);
	const newSearch = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items?query=${encodeURIComponent("年越しそば")}`, {
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(
		z.object({ items: z.array(z.unknown()) }).parse(await newSearch.json())
			.items.length,
		1,
	);

	// DELETE 後の論理削除・FTS5 即時除外・再削除 404
	const deleteShared = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.shared}`, {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(deleteShared.status, 200);
	const deleteSharedAgain = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items/${createdIds.shared}`, {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(deleteSharedAgain.status, 404);

	// メンバー削除で配下のメンバー記憶と FTS5 も即時除外される
	const deleteMember = await handleFamilyMemoryAdminRequest(
		makeAuthRequest("/members/user-taro", {
			method: "DELETE",
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(deleteMember.status, 200);
	const afterMemberDelete = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(`/items?query=${encodeURIComponent("抹茶パフェ")}`, {
			token: ADMIN_TOKEN,
		}),
		deps,
	);
	assert.equal(
		z
			.object({ items: z.array(z.unknown()) })
			.parse(await afterMemberDelete.json()).items.length,
		0,
	);
});

test("実Pino監査ログ: 操作メタデータのみを記録し、記憶本文・メンバー本文・検索語・認証トークンを出さない", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "sincro-admin-audit-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const dbPath = join(directory, "audit.db");

	const script = `
import { SimpleAuth } from "@mastra/core/server";
import { createServiceLogger } from "./src/mastra/logging.ts";
import { createFamilyMemoryRepository } from "./src/mastra/familyMemory/repository.ts";
import { createSimpleAuthAdminAuthorizer } from "./src/mastra/familyMemory/adminAuth.ts";
import { handleFamilyMemoryAdminRequest } from "./src/mastra/familyMemory/adminRoutes.ts";

const token = "secret-admin-token-for-audit-log-test-12345";
const logger = createServiceLogger(true);
const repository = createFamilyMemoryRepository({ url: "file:${dbPath}" });
await repository.initialize();
const auth = new SimpleAuth({ tokens: { [token]: { id: "local-admin" } } });
const deps = { repository, authorize: createSimpleAuthAdminAuthorizer(auth), logger };
const base = "http://127.0.0.1:4111/api/sincro/family-memory";

await handleFamilyMemoryAdminRequest(new Request(base + "/items"), deps);
await handleFamilyMemoryAdminRequest(new Request(base + "/members/user-hana", {
	method: "PUT",
	headers: { authorization: "Bearer " + token, "content-type": "application/json" },
	body: JSON.stringify({ display_name: "極秘メンバー表示名", nickname: "極秘ニックネーム", relationship: "極秘続柄" }),
}), deps);
const created = await handleFamilyMemoryAdminRequest(new Request(base + "/items", {
	method: "POST",
	headers: { authorization: "Bearer " + token, "content-type": "application/json" },
	body: JSON.stringify({ kind: "shared", category: "fact", content: "極秘の記憶本文テキスト", importance: 5 }),
}), deps);
const createdJson = await created.json();
await handleFamilyMemoryAdminRequest(new Request(base + "/items?query=" + encodeURIComponent("極秘検索クエリ"), {
	headers: { authorization: "Bearer " + token },
}), deps);
await handleFamilyMemoryAdminRequest(new Request(base + "/items/" + createdJson.item.id, {
	method: "DELETE",
	headers: { authorization: "Bearer " + token },
}), deps);
await handleFamilyMemoryAdminRequest(new Request(base + "/items/" + encodeURIComponent("極秘不正パスID"), {
	method: "DELETE",
	headers: { authorization: "Bearer " + token },
}), deps);
await repository.close();
`;

	const result = spawnSync(
		process.execPath,
		["--import", "tsx", "--input-type=module", "-e", script],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stderr, "");

	// 秘密・本文・検索語・未検証パス断片が一切出力されないこと
	for (const forbidden of [
		"secret-admin-token-for-audit-log-test-12345",
		"極秘メンバー表示名",
		"極秘ニックネーム",
		"極秘続柄",
		"極秘の記憶本文テキスト",
		"極秘検索クエリ",
		"極秘不正パスID",
	]) {
		assert(
			!result.stdout.includes(forbidden),
			`Audit log must not contain "${forbidden}"`,
		);
	}

	const rows = result.stdout
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(rows.length, 6);
	assert.equal(rows[0].event, "family_memory_admin");
	assert.equal(rows[0].action, "list_items");
	assert.equal(rows[0].outcome, "rejected");
	assert.equal(rows[0].status_code, 401);

	assert.equal(rows[1].action, "upsert_member");
	assert.equal(rows[1].target_kind, "member_profile");
	assert.equal(rows[1].target_id, "user-hana");
	assert.equal(rows[1].status_code, 201);
	assert.equal(rows[1].actor_user_id, "local-admin");

	assert.equal(rows[2].action, "create_item");
	assert.equal(rows[2].target_kind, "shared");
	assert.equal(typeof rows[2].target_id, "string");
	assert.equal(rows[2].status_code, 201);

	assert.equal(rows[3].action, "list_items");
	assert.equal(rows[3].status_code, 200);

	assert.equal(rows[4].action, "delete_item");
	assert.equal(rows[4].target_kind, "shared");
	assert.equal(rows[4].target_id, rows[2].target_id);
	assert.equal(rows[4].status_code, 200);

	assert.equal(rows[5].action, "delete_item");
	assert.equal(rows[5].status_code, 400);
	assert.equal(rows[5].target_id, undefined);
});

test("実HTTPサーバー: 管理APIでの更新・削除が次回の家族エージェントプロンプト注入へ即座に反映される", {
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
	const directory = await mkdtemp(join(tmpdir(), "sincro-admin-http-"));
	cleanup.push(() => rm(directory, { recursive: true, force: true }));

	const llmRequests: Array<{
		messages: Array<{ role: string; content: unknown }>;
	}> = [];
	const modelServer = createServer(async (req, response) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		llmRequests.push(llmRequestSchema.parse(JSON.parse(body)));
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		response.write(
			`data: ${JSON.stringify({
				id: "test",
				object: "chat.completion.chunk",
				created: 0,
				model: "test",
				choices: [
					{
						index: 0,
						delta: { role: "assistant", content: "了解！" },
						finish_reason: null,
					},
				],
			})}\n\n`,
		);
		response.write(
			`data: ${JSON.stringify({
				id: "test",
				object: "chat.completion.chunk",
				created: 0,
				model: "test",
				choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			})}\n\n`,
		);
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) =>
		modelServer.listen(0, "127.0.0.1", resolve),
	);
	cleanup.push(() => {
		modelServer.closeAllConnections();
		return new Promise<void>((resolve) => modelServer.close(() => resolve()));
	});

	Object.assign(process.env, {
		SINCRO_AGENT_ADMIN_TOKEN: ADMIN_TOKEN,
		SINCRO_AGENT_LLM_URL: `http://127.0.0.1:${portOf(modelServer)}/v1`,
		SINCRO_AGENT_LLM_MODEL: "test",
		SINCRO_AGENT_DB_URL: `file:${join(directory, "admin-http.db")}`,
		SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET: "512",
		MASTRA_TELEMETRY_DISABLED: "true",
		MASTRA_MODEL_ROUTER_DISABLE_NETWORK: "true",
	});

	const { mastra } = await import("../application.js");
	cleanup.push(() => mastra.shutdown());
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

	const apiBase = `http://127.0.0.1:${portOf(server)}/api`;
	const adminBase = `${apiBase}/sincro/family-memory`;
	const authHeaders = {
		authorization: `Bearer ${ADMIN_TOKEN}`,
		"content-type": "application/json",
	};

	// 未認証の HTTP 要求は 401 で拒否される
	const unauth = await fetch(`${adminBase}/items`);
	assert.equal(unauth.status, 401);

	// メンバー登録と記憶作成
	const memberRes = await fetch(`${adminBase}/members/user-taro`, {
		method: "PUT",
		headers: authHeaders,
		body: JSON.stringify({
			display_name: "太郎",
			nickname: "たろちゃん",
			relationship: "長男",
			role: "admin",
		}),
	});
	assert.equal(memberRes.status, 201);

	const sharedRes = await fetch(`${adminBase}/items`, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({
			kind: "shared",
			category: "event",
			content: "誤登録の北海道旅行予定",
			importance: 5,
		}),
	});
	assert.equal(sharedRes.status, 201);
	const sharedId = z
		.object({ item: z.object({ id: z.string() }) })
		.parse(await sharedRes.json()).item.id;

	const memberMemRes = await fetch(`${adminBase}/items`, {
		method: "POST",
		headers: authHeaders,
		body: JSON.stringify({
			kind: "member",
			user_id: "user-taro",
			category: "preference",
			content: "削除される不要な好みメモ",
			importance: 5,
		}),
	});
	assert.equal(memberMemRes.status, 201);
	const memberMemId = z
		.object({ item: z.object({ id: z.string() }) })
		.parse(await memberMemRes.json()).item.id;

	// 共有記憶を修正し、メンバー記憶を削除する
	const patchRes = await fetch(`${adminBase}/items/${sharedId}`, {
		method: "PATCH",
		headers: authHeaders,
		body: JSON.stringify({ content: "正しい沖縄旅行予定" }),
	});
	assert.equal(patchRes.status, 200);

	const deleteRes = await fetch(`${adminBase}/items/${memberMemId}`, {
		method: "DELETE",
		headers: authHeaders,
	});
	assert.equal(deleteRes.status, 200);

	// 次回の家族エージェント会話に修正後のみが注入され、誤登録・削除済みが含まれないこと
	const streamRes = await fetch(`${apiBase}/agents/sincromisor-family/stream`, {
		method: "POST",
		headers: {
			...authHeaders,
			"x-sincro-speaker-id": "user-taro",
		},
		body: JSON.stringify({
			messages: [{ role: "user", content: "旅行の予定どうだっけ？" }],
			memory: {
				thread: "sincromisor:admin-verify-1",
				resource: "sincromisor-local",
			},
		}),
	});
	assert.equal(streamRes.status, 200);
	await streamRes.text();

	const systemPrompt = JSON.stringify(
		llmRequests[0].messages.filter((m) => m.role === "system"),
	);
	assert(systemPrompt.includes("正しい沖縄旅行予定"));
	assert(!systemPrompt.includes("誤登録の北海道旅行予定"));
	assert(!systemPrompt.includes("削除される不要な好みメモ"));

	// FTS5 検索でも更新後のみヒットすること
	const searchAfter = await fetch(
		`${adminBase}/items?query=${encodeURIComponent("沖縄旅行")}`,
		{ headers: authHeaders },
	);
	assert.equal(searchAfter.status, 200);
	const searchAfterJson = z
		.object({ items: z.array(z.object({ id: z.string() })) })
		.parse(await searchAfter.json());
	assert.deepEqual(
		searchAfterJson.items.map((item) => item.id),
		[sharedId],
	);
});

test("管理操作はJSONとCookieの同一オリジンを要求し、既存ロールを保持する", async (t) => {
	const repository = createFamilyMemoryRepository({ url: "file::memory:" });
	t.after(() => repository.close());
	await repository.initialize();
	const auth = new SimpleAuth({
		tokens: { [ADMIN_TOKEN]: { id: "actor-admin" } },
	});
	const deps = { repository, authorize: createSimpleAuthAdminAuthorizer(auth) };
	const path = "/members/role-user";
	const body = JSON.stringify({ display_name: "名前" });
	const cookie = { cookie: `mastra-token=${ADMIN_TOKEN}` };
	for (const token of ["constructor", "__proto__", "toString"]) {
		const response = await handleFamilyMemoryAdminRequest(
			makeAuthRequest(path, { method: "PUT", body, token }),
			deps,
		);
		assert.equal(response.status, 401);
	}
	for (const headers of [
		cookie,
		{
			...cookie,
			origin: "https://other.test",
			authorization: "Bearer constructor",
		},
		{ ...cookie, "sec-fetch-site": "cross-site" },
	]) {
		const response = await handleFamilyMemoryAdminRequest(
			makeAuthRequest(path, { method: "PUT", body, headers }),
			deps,
		);
		assert.equal(response.status, 403);
	}
	const unsupported = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(path, {
			method: "PUT",
			body,
			token: ADMIN_TOKEN,
			headers: { "content-type": "text/plain" },
		}),
		deps,
	);
	assert.equal(unsupported.status, 415);
	const created = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(path, {
			method: "PUT",
			body: JSON.stringify({ display_name: "名前", role: "guest" }),
			headers: { ...cookie, "sec-fetch-site": "same-origin" },
		}),
		deps,
	);
	assert.equal(created.status, 201);
	const updated = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(path, {
			method: "PUT",
			body,
			headers: { ...cookie, origin: new URL(BASE_URL).origin },
		}),
		deps,
	);
	assert.equal(updated.status, 200);
	assert.equal((await repository.getMember("role-user"))?.role, "guest");
	const denied = await handleFamilyMemoryAdminRequest(
		makeAuthRequest(path, { method: "DELETE", headers: cookie }),
		deps,
	);
	assert.equal(denied.status, 403);
});

test("明示記憶統合APIは管理者とCSRFを検証し結果を監査する", async (t) => {
	const repository = createFamilyMemoryRepository({ url: "file::memory:" });
	t.after(() => repository.close());
	await repository.initialize();
	const auth = new SimpleAuth({
		tokens: { [ADMIN_TOKEN]: { id: "consolidation-admin" } },
	});
	let calls = 0;
	const records: unknown[] = [];
	const deps = {
		repository,
		authorize: createSimpleAuthAdminAuthorizer(auth),
		consolidation: {
			async triggerNow() {
				calls++;
				return {
					outcome: "success" as const,
					processedCount: 2,
					added: 1,
					updated: 0,
					deleted: 0,
				};
			},
		},
		logger: {
			info: (_message: string, fields: unknown) => records.push(fields),
			warn: () => {},
			error: () => {},
		},
	};
	const invoke = (headers: Record<string, string>) =>
		handleFamilyMemoryAdminRequest(
			makeAuthRequest("/consolidate", { method: "POST", body: "{}", headers }),
			deps,
		);
	assert.equal((await invoke({})).status, 401);
	assert.equal(
		(
			await invoke({
				cookie: `mastra-token=${ADMIN_TOKEN}`,
				origin: "https://elsewhere.test",
			})
		).status,
		403,
	);
	assert.equal(calls, 0);
	const result = await invoke({ authorization: `Bearer ${ADMIN_TOKEN}` });
	assert.equal(result.status, 200);
	assert.equal((await result.json()).processed_count, 2);
	assert.equal(calls, 1);
	assert(
		JSON.stringify(records).includes('"actor_user_id":"consolidation-admin"'),
	);
	assert(JSON.stringify(records).includes('"action":"consolidate"'));
});
