/**
 * 一時ファイル LibSQL 上で家族キャラクター長期記憶スキーマの初期化、4層 CRUD、
 * FTS5 検索（論理削除・メンバー削除の即時反映）、統合キュー、トランザクションを検証する。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFamilyMemoryRepository } from "../familyMemory/repository.js";

async function openTempRepository(t: test.TestContext) {
	const directory = await mkdtemp(join(tmpdir(), "sincro-family-repo-"));
	let tick = 0;
	const repo = createFamilyMemoryRepository({
		url: `file:${join(directory, "family.db")}`,
		now: () => {
			tick += 1;
			return new Date(Date.UTC(2026, 11, 27, 0, 0, tick)).toISOString();
		},
	});
	t.after(async () => {
		await repo.close();
		await rm(directory, { recursive: true, force: true });
	});
	await repo.initialize();
	return repo;
}

test("4層記憶のCRUDとFTS5検索・論理削除即時除外が一時ファイルLibSQLで動作する", async (t) => {
	const repo = await openTempRepository(t);
	// initialize の冪等性を確認する。
	await repo.initialize();

	// 1. 家族メンバー CRUD
	const taro = await repo.upsertMember({
		userId: "user-taro",
		displayName: "太郎",
		nickname: "たろちゃん",
		relationship: "長男",
		role: "admin",
	});
	assert.equal(taro.userId, "user-taro");
	assert.equal(taro.nickname, "たろちゃん");
	assert.equal(taro.role, "admin");

	const hanako = await repo.upsertMember({
		userId: "user-hanako",
		displayName: "花子",
		relationship: "母",
	});
	assert.equal(hanako.role, "member");
	assert.equal((await repo.listMembers()).length, 2);

	const updatedTaro = await repo.upsertMember({
		userId: "user-taro",
		displayName: "太郎",
		nickname: "たろう",
		relationship: "長男",
		role: "admin",
	});
	assert.equal(updatedTaro.nickname, "たろう");

	// 2. 家族共有記憶 CRUD と FTS5 同期
	const sharedHigh = await repo.createSharedMemory({
		category: "event",
		content: "今週末は家族みんなで京都へ旅行する予定",
		importance: 5,
		sourceSessionId: "sess-1",
	});
	const sharedLow = await repo.createSharedMemory({
		category: "rule",
		content: "日曜の朝はパンケーキを作る",
		importance: 2,
	});
	const sharedList = await repo.listSharedMemories();
	assert.deepEqual(
		sharedList.map((item) => item.id),
		[sharedHigh.id, sharedLow.id],
	);

	const ftsSharedBefore = await repo.searchFts("京都", {
		sourceTypes: ["shared"],
	});
	assert.deepEqual(
		ftsSharedBefore.map((hit) => hit.recordId),
		[sharedHigh.id],
	);

	const updatedShared = await repo.updateSharedMemory(sharedHigh.id, {
		content: "今週末は奈良の鹿を見に行く予定へ変更",
		importance: 4,
	});
	assert.equal(updatedShared?.content, "今週末は奈良の鹿を見に行く予定へ変更");
	assert.equal(
		(await repo.searchFts("京都", { sourceTypes: ["shared"] })).length,
		0,
	);
	assert.deepEqual(
		(await repo.searchFts("奈良", { sourceTypes: ["shared"] })).map(
			(hit) => hit.recordId,
		),
		[sharedHigh.id],
	);

	assert.equal(await repo.deleteSharedMemory(sharedHigh.id), true);
	assert.equal(await repo.deleteSharedMemory(sharedHigh.id), false);
	assert.equal(await repo.getSharedMemory(sharedHigh.id), undefined);
	assert.equal(
		(await repo.searchFts("奈良", { sourceTypes: ["shared"] })).length,
		0,
	);

	// 3. メンバー記憶 CRUD とメンバー削除時の FTS5 即時除外
	const taroMem = await repo.createMemberMemory({
		userId: "user-taro",
		category: "preference",
		content: "抹茶ラテと焙煎coffeeが好き",
		importance: 4,
	});
	const hanakoMem = await repo.createMemberMemory({
		userId: "user-hanako",
		category: "hobby",
		content: "庭でバラとハーブを育てている",
		importance: 5,
	});
	assert.equal((await repo.listMemberMemories("user-taro")).length, 1);
	assert.deepEqual(
		(
			await repo.searchFts("coffee", {
				sourceTypes: ["member"],
				userId: "user-taro",
			})
		).map((hit) => hit.recordId),
		[taroMem.id],
	);

	await repo.updateMemberMemory(hanakoMem.id, {
		content: "庭でチューリップを育てている",
	});
	assert.equal(
		(await repo.searchFts("チューリップ", { sourceTypes: ["member"] })).length,
		1,
	);
	assert.equal(await repo.deleteMember("user-hanako"), true);
	assert.equal(await repo.getMember("user-hanako"), undefined);
	assert.equal(await repo.getMemberMemory(hanakoMem.id), undefined);
	assert.equal(
		(await repo.searchFts("チューリップ", { sourceTypes: ["member"] })).length,
		0,
	);

	// 4. エピソード記憶 CRUD・日本語/英語 FTS5 検索・論理削除除外
	const epKyoto = await repo.createEpisode({
		sessionId: "sess-10",
		speakerUserId: "user-taro",
		occurredAt: "2026-12-20T09:00:00.000Z",
		summary: "太郎と京都の紅葉と猫カフェの話をした",
		keywords: "京都 紅葉 猫",
	});
	const epRobot = await repo.createEpisode({
		sessionId: "sess-11",
		speakerUserId: "user-taro",
		occurredAt: "2026-12-21T09:00:00.000Z",
		summary: "Rust と TypeScript のビルド速度を比較した",
		keywords: "Rust TypeScript",
	});

	assert.deepEqual(
		(await repo.searchEpisodes("京都どうだった？", 5)).map((ep) => ep.id),
		[epKyoto.id],
	);
	assert.deepEqual(
		(await repo.searchEpisodes("猫", 5)).map((ep) => ep.id),
		[epKyoto.id],
	);
	assert.deepEqual(
		(await repo.searchEpisodes("typescript の件", 5)).map((ep) => ep.id),
		[epRobot.id],
	);
	// FTS5 の構文記号を含む入力でも安全に処理されること。
	assert.deepEqual(await repo.searchEpisodes('"""()***:--', 5), []);

	assert.equal(await repo.deleteEpisode(epKyoto.id), true);
	assert.deepEqual(await repo.searchEpisodes("京都", 5), []);

	// 5. 自己成長メモ CRUD と FTS5 除外
	const selfNote = await repo.createSelfNote({
		content: "朝の挨拶では相手の予定を気遣うと喜ばれる",
		importance: 5,
	});
	assert.equal((await repo.listSelfNotes()).length, 1);
	await repo.updateSelfNote(selfNote.id, {
		content: "朝の挨拶では天気と予定を気遣う",
	});
	assert.equal(
		(await repo.searchFts("天気", { sourceTypes: ["self_note"] })).length,
		1,
	);
	assert.equal(await repo.deleteSelfNote(selfNote.id), true);
	assert.equal(
		(await repo.searchFts("天気", { sourceTypes: ["self_note"] })).length,
		0,
	);
});

test("非同期統合キューの状態遷移・制約検証・トランザクションロールバックが機能する", async (t) => {
	const repo = await openTempRepository(t);

	const queued = await repo.enqueueConsolidation({
		sessionId: "sess-q1",
		userId: "local-default",
		userText: "今日はカレーを作ったよ",
		assistantText: "おいしそうだね！",
	});
	assert.equal(queued.status, "pending");
	assert.equal(queued.retryCount, 0);
	assert.equal(queued.processedAt, undefined);

	assert.equal(
		await repo.updateConsolidationStatus(queued.id, "processing"),
		true,
	);
	assert.equal(
		await repo.updateConsolidationStatus(queued.id, "failed", {
			incrementRetry: true,
		}),
		true,
	);
	const failedItems = await repo.listConsolidationQueue({ status: "failed" });
	assert.equal(failedItems.length, 1);
	assert.equal(failedItems[0].retryCount, 1);
	assert(failedItems[0].processedAt);

	// 重要度・空本文の制約違反を明示拒否する。
	await assert.rejects(
		() =>
			repo.createSharedMemory({
				category: "fact",
				content: "範囲外",
				importance: 6,
			}),
		RangeError,
	);
	await assert.rejects(
		() =>
			repo.createSharedMemory({
				category: "fact",
				content: "   ",
				importance: 3,
			}),
		RangeError,
	);

	// トランザクション内で例外が起きた場合、本体と FTS5 の両方がロールバックされる。
	await assert.rejects(
		() =>
			repo.withTransaction(async (tx) => {
				await tx.createSharedMemory({
					category: "fact",
					content: "ロールバックされるべき秘密メモ",
					importance: 5,
				});
				throw new Error("Simulated transaction abort");
			}),
		/Simulated transaction abort/,
	);
	assert.equal((await repo.listSharedMemories()).length, 0);
	assert.equal((await repo.searchFts("ロールバック")).length, 0);
});

test("並行する家族記憶とMastraの操作を共有接続で直列化し外部キーを維持する", async (t) => {
	const { createSerializedSqliteClient } = await import(
		"../familyMemory/serializedClient.js"
	);
	const { LibSQLStore } = await import("@mastra/libsql");
	const directory = await mkdtemp(join(tmpdir(), "sincro-shared-db-"));
	const client = createSerializedSqliteClient(
		`file:${join(directory, "shared.db")}`,
	);
	const store = new LibSQLStore({ id: "shared-db", client });
	const repo = createFamilyMemoryRepository({ client });
	t.after(async () => {
		await store.close();
		await rm(directory, { recursive: true, force: true });
	});
	await repo.initialize();
	await store.init();
	const memory = store.stores.memory;
	assert(memory);
	const writes = Array.from({ length: 8 }, (_, index) =>
		repo.upsertMember({
			userId: `member-${index}`,
			displayName: `名前${index}`,
			role: "guest",
		}),
	);
	await Promise.all([
		...writes,
		memory.saveThread({
			thread: {
				id: "thread-shared",
				title: "共有接続テスト",
				resourceId: "resource",
				createdAt: new Date(),
				updatedAt: new Date(),
			},
		}),
		repo.listMembers(),
	]);
	await repo.upsertMember({ userId: "member-0", displayName: "名前更新" });
	assert.equal((await repo.getMember("member-0"))?.role, "guest");
	const item = await repo.createMemberMemory({
		userId: "member-0",
		category: "fact",
		content: "消去対象",
		importance: 5,
	});
	assert.equal(
		(await client.execute("PRAGMA foreign_keys")).rows[0].foreign_keys,
		1,
	);
	assert.equal(
		(await client.execute("PRAGMA busy_timeout")).rows[0].timeout,
		5000,
	);
	await repo.deleteMember("member-0");
	assert.equal(await repo.getMemberMemory(item.id), undefined);
	assert.equal((await repo.searchFts("消去対象")).length, 0);
	await repo.close();
	assert.equal(client.closed, false);
});

test("カテゴリと話者の絞り込みは取得件数上限より先に適用する", async (t) => {
	const repo = await openTempRepository(t);
	const { listAdminItems } = await import(
		"../familyMemory/adminItemQueries.js"
	);
	await repo.withTransaction(async (tx) => {
		await tx.createSharedMemory({
			category: "wanted",
			content: "検索語 長い本文",
			importance: 1,
		});
		await tx.createEpisode({
			sessionId: "older",
			speakerUserId: "wanted",
			summary: "対象エピソード",
			occurredAt: "2025-01-01",
		});
		for (let i = 0; i < 500; i++) {
			await tx.createSharedMemory({
				category: "other",
				content: "検索語",
				importance: 5,
			});
			await tx.createEpisode({
				sessionId: "newer",
				speakerUserId: "other",
				summary: "他の記憶",
				occurredAt: "2026-01-01",
			});
		}
	});
	const list = await listAdminItems(repo, {
		kind: "shared",
		category: "wanted",
		limit: 10,
		offset: 0,
	});
	assert.equal(list.items.length, 1);
	const fts = await listAdminItems(repo, {
		kind: "shared",
		category: "wanted",
		query: "検索語",
		limit: 10,
		offset: 0,
	});
	assert.equal(fts.items.length, 1);
	const episode = await listAdminItems(repo, {
		kind: "episode",
		user_id: "wanted",
		limit: 10,
		offset: 0,
	});
	assert.equal(episode.items.length, 1);
});
