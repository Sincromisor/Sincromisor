/**
 * 話者ヘッダー正規化、複数ユーザー切替時の予算内スナップショット組み立て、
 * ゲストロール制限、および読み取り障害時の空記憶フォールバックを検証する。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MastraCompositeStore } from "@mastra/core/storage";
import { LibSQLStore } from "@mastra/libsql";
import { createFamilyAgent } from "../agents/family.js";
import {
	buildFamilyMemorySnapshot,
	estimateTokens,
} from "../familyMemory/promptSnapshot.js";
import {
	parseSpeakerHeaders,
	runWithSpeakerContext,
} from "../familyMemory/speakerContext.js";
import {
	DEFAULT_SPEAKER_ID,
	type FamilyMember,
	type FamilyMemoryReader,
} from "../familyMemory/types.js";
import { createServiceLogger } from "../logging.js";

test("話者ヘッダーを契約どおりに正規化し、不正値は既定値へフォールバックする", () => {
	const parsed = parseSpeakerHeaders(
		new Headers({
			"X-Sincro-Speaker-Id": "  family:taro_01  ",
			"X-Sincro-Speaker-Name": encodeURIComponent("太郎\n\tさん"),
			"X-Sincro-Speaker-Role": "ADMIN",
		}),
	);
	assert.deepEqual(parsed, {
		userId: "family:taro_01",
		displayName: "太郎さん",
		role: "admin",
		roleFromHeader: true,
	});

	// 不正ID・未指定ロール・URL非エンコード文字でも例外にせず安全に正規化する。
	const fallback = parseSpeakerHeaders(
		new Headers({
			"X-Sincro-Speaker-Id": "invalid id with space!",
			"X-Sincro-Speaker-Name": "%E0%A4%A",
			"X-Sincro-Speaker-Role": "superuser",
		}),
	);
	assert.equal(fallback.userId, DEFAULT_SPEAKER_ID);
	assert.equal(fallback.displayName, "%E0%A4%A");
	assert.equal(fallback.role, "guest");

	const empty = parseSpeakerHeaders(new Headers());
	assert.deepEqual(empty, {
		userId: DEFAULT_SPEAKER_ID,
		role: "member",
	});
});

test("複数ユーザーの話者切替と優先度順・予算内の決定論的切り詰めを確認する", () => {
	const taro: FamilyMember = {
		userId: "user-taro",
		displayName: "太郎",
		nickname: "たろちゃん",
		relationship: "長男",
		role: "admin",
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};
	const hanako: FamilyMember = {
		userId: "user-hanako",
		displayName: "花子",
		nickname: "おかあさん",
		relationship: "母",
		role: "member",
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};
	const sharedMemories = [
		{
			id: "s1",
			category: "event",
			content: "日曜日に家族みんなで動物園へ行く",
			importance: 5,
			createdAt: "2026-12-20T00:00:00.000Z",
			updatedAt: "2026-12-20T00:00:00.000Z",
		},
		{
			id: "s2",
			category: "rule",
			content: "夕食は19時に全員で食べる",
			importance: 4,
			createdAt: "2026-12-20T00:00:00.000Z",
			updatedAt: "2026-12-20T00:00:00.000Z",
		},
	];
	const selfNotes = [
		{
			id: "n1",
			content: "相手の体調を気遣う一言を添える",
			importance: 5,
			createdAt: "2026-12-20T00:00:00.000Z",
			updatedAt: "2026-12-20T00:00:00.000Z",
		},
	];
	const relatedEpisodes = [
		{
			id: "e1",
			sessionId: "sess-1",
			speakerUserId: "user-taro",
			occurredAt: "2026-12-25T10:00:00.000Z",
			summary: "太郎と動物園のパンダについて盛り上がった",
			keywords: "動物園 パンダ",
			createdAt: "2026-12-25T10:00:00.000Z",
		},
	];

	// 十分な予算なら全4優先度が含まれ、話者切替で現在話者と他メンバーが入れ替わる。
	const taroSnap = buildFamilyMemorySnapshot(
		{
			speaker: { userId: "user-taro", role: "admin" },
			currentMember: taro,
			currentMemberMemories: [
				{
					id: "m-taro",
					userId: "user-taro",
					category: "preference",
					content: "濃い目のコーヒーが好き",
					importance: 5,
					createdAt: "2026-12-20T00:00:00.000Z",
					updatedAt: "2026-12-20T00:00:00.000Z",
				},
			],
			otherMembers: [hanako],
			sharedMemories,
			selfNotes,
			relatedEpisodes,
		},
		512,
	);
	assert(taroSnap.text.includes("たろちゃん"));
	assert(taroSnap.text.includes("濃い目のコーヒーが好き"));
	assert(taroSnap.text.includes("動物園へ行く"));
	assert(taroSnap.text.includes("おかあさん"));
	assert(taroSnap.text.includes("体調を気遣う"));
	assert(taroSnap.text.includes("パンダ"));
	assert(taroSnap.estimatedTokens <= 512);

	// 厳しい予算（145トークン）では低優先度（自己メモ・エピソード）が先に切り詰められ、予算内に収まる。
	const tightBudget = 145;
	const tightSnap = buildFamilyMemorySnapshot(
		{
			speaker: { userId: "user-taro", role: "admin" },
			currentMember: taro,
			currentMemberMemories: [
				{
					id: "m-taro",
					userId: "user-taro",
					category: "preference",
					content: "濃い目のコーヒーが好き",
					importance: 5,
					createdAt: "2026-12-20T00:00:00.000Z",
					updatedAt: "2026-12-20T00:00:00.000Z",
				},
			],
			otherMembers: [hanako],
			sharedMemories,
			selfNotes,
			relatedEpisodes,
		},
		tightBudget,
	);
	assert(tightSnap.estimatedTokens <= tightBudget);
	assert.equal(estimateTokens(tightSnap.text), tightSnap.estimatedTokens);
	assert(tightSnap.text.includes("たろちゃん"));
	assert(tightSnap.text.includes("濃い目のコーヒーが好き"));
	assert.equal(tightSnap.counts.episodes, 0);

	// ゲストロールは家族共有記憶のみ参照し、メンバー記憶・他メンバー・自己メモ・エピソードを除外する。
	const guestSnap = buildFamilyMemorySnapshot(
		{
			speaker: { userId: "guest-1", displayName: "来客A", role: "guest" },
			currentMember: taro,
			currentMemberMemories: [
				{
					id: "m-taro",
					userId: "user-taro",
					category: "preference",
					content: "非公開のメンバー記憶",
					importance: 5,
					createdAt: "2026-12-20T00:00:00.000Z",
					updatedAt: "2026-12-20T00:00:00.000Z",
				},
			],
			otherMembers: [hanako],
			sharedMemories,
			selfNotes,
			relatedEpisodes,
		},
		512,
	);
	assert(guestSnap.text.includes("来客A（ゲスト）"));
	assert(guestSnap.text.includes("動物園へ行く"));
	assert(!guestSnap.text.includes("非公開のメンバー記憶"));
	assert(!guestSnap.text.includes("おかあさん"));
	assert(!guestSnap.text.includes("体調を気遣う"));
	assert(!guestSnap.text.includes("パンダ"));
});

test("記憶読み取り障害時は構造化警告ログを残して空記憶で通常会話を継続する", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "sincro-family-fallback-"));
	const capturedBodies: string[] = [];
	const llmServer = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		capturedBodies.push(body);
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		for (const choice of [
			{
				delta: { role: "assistant", content: "通常どおりお話しできるよ。" },
				finish_reason: null,
			},
			{ delta: {}, finish_reason: "stop" },
		]) {
			res.write(
				`data: ${JSON.stringify({
					id: "test",
					object: "chat.completion.chunk",
					created: 0,
					model: "test",
					choices: [{ index: 0, ...choice }],
				})}\n\n`,
			);
		}
		res.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) =>
		llmServer.listen(0, "127.0.0.1", resolve),
	);
	const address = llmServer.address();
	assert(address && typeof address !== "string");

	const defaultStore = new LibSQLStore({
		id: "fallback-test-libsql",
		url: `file:${join(directory, "mastra.db")}`,
	});
	const storage = new MastraCompositeStore({
		id: "fallback-test-storage",
		default: defaultStore,
		domains: { observability: false },
	});
	t.after(async () => {
		await defaultStore.close();
		llmServer.closeAllConnections();
		await new Promise<void>((resolve) => llmServer.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	});

	const failingReader: FamilyMemoryReader = {
		getMember: async () => {
			throw Object.assign(new Error("private-db-secret-detail"), {
				name: "LibsqlError",
				code: "SQLITE_BUSY",
			});
		},
		listMembers: async () => [],
		listSharedMemories: async () => [],
		listMemberMemories: async () => [],
		listSelfNotes: async () => [],
		searchEpisodes: async () => [],
	};

	const logger = createServiceLogger(false);
	const warnings: unknown[][] = [];
	logger.warn = (...args: unknown[]) => {
		warnings.push(args);
	};

	const familyAgent = createFamilyAgent({
		model: {
			providerId: "llama-server",
			modelId: "test",
			url: `http://127.0.0.1:${address.port}/v1`,
		},
		storage,
		familyMemory: failingReader,
		tokenBudget: 512,
		logger,
	});

	const text = await runWithSpeakerContext(
		{ userId: "user-taro", role: "member" },
		async () => {
			const stream = await familyAgent.stream(
				[{ role: "user", content: "元気？" }],
				{
					memory: {
						resource: "sincromisor-local",
						thread: "sincromisor:fallback-session",
					},
				},
			);
			const output = await stream.text;
			await stream.consumeStream();
			assert.equal(await stream.finishReason, "stop");
			return output;
		},
	);

	assert.equal(text, "通常どおりお話しできるよ。");
	assert.equal(capturedBodies.length, 1);
	assert(
		!capturedBodies[0].includes(
			"家族キャラクターの長期記憶スナップショット（読み取り専用）",
		),
	);
	assert(!capturedBodies[0].includes("## 現在の話者"));
	assert(!capturedBodies[0].includes("## 家族の共有記憶"));
	assert.equal(warnings.length, 1);
	const serializedWarn = JSON.stringify(warnings[0]);
	assert(serializedWarn.includes('"event":"family_memory_inject"'));
	assert(serializedWarn.includes('"outcome":"fallback_empty"'));
	assert(serializedWarn.includes('"speaker_id":"user-taro"'));
	assert(serializedWarn.includes('"exception_type":"LibsqlError"'));
	assert(serializedWarn.includes('"error_code":"SQLITE_BUSY"'));
	assert(!serializedWarn.includes("private-db-secret-detail"));
});

test("自動作成プロフィールでは話者ヘッダーの表示名を利用する", () => {
	const input = {
		speaker: {
			userId: "local-default",
			displayName: "利用者名",
			role: "member" as const,
		},
		currentMember: {
			userId: "local-default",
			displayName: "local-default",
			role: "member" as const,
			createdAt: "",
			updatedAt: "",
		},
		currentMemberMemories: [],
		otherMembers: [],
		sharedMemories: [],
		selfNotes: [],
		relatedEpisodes: [],
	};
	const snapshot = buildFamilyMemorySnapshot(input, 512);
	assert(snapshot.text.includes("利用者名"));
	assert(!snapshot.text.includes("local-default"));
	assert(
		buildFamilyMemorySnapshot(
			{
				...input,
				currentMember: { ...input.currentMember, displayName: "登録名" },
			},
			512,
		).text.includes("登録名"),
	);
});
