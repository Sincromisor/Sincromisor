/**
 * 家族キャラクター長期記憶リポジトリの接続所有とトランザクション境界を提供する。
 *
 * 本リポジトリは単一接続を利用し、すべての書き込み操作（本体テーブル + FTS5 同期）を
 * トランザクション内で原子的に実行する。自前接続の場合は終了時に `close()` で解放する。共有接続は注入元が所有する。
 */
import type { Client } from "@libsql/client";
import {
	type ConsolidationQueueStore,
	createConsolidationQueueStore,
} from "./consolidationQueueStore.js";
import { createEpisodeStore, type EpisodeStore } from "./episodeStore.js";
import type { SqlExecutor } from "./fts.js";
import {
	createMemberMemoryStore,
	type MemberMemoryStore,
} from "./memberMemoryStore.js";
import { createMemberStore, type FamilyMemberStore } from "./memberStore.js";
import { initializeFamilyMemorySchema } from "./schema.js";
import { createSerializedSqliteClient } from "./serializedClient.js";
import { createSelfNoteStore, type SelfNoteStore } from "./selfNoteStore.js";
import {
	createSharedMemoryStore,
	type SharedMemoryStore,
} from "./sharedMemoryStore.js";
import type { FamilyMemoryReader } from "./types.js";

/** 単一トランザクション内で利用できる全ストア操作。 */
export type FamilyMemoryTx = FamilyMemberStore &
	SharedMemoryStore &
	MemberMemoryStore &
	EpisodeStore &
	SelfNoteStore &
	ConsolidationQueueStore;

/** 家族記憶ストアの公開リポジトリ境界。後続の管理者 API と非同期統合ワーカーも同じ境界を使う。 */
export type FamilyMemoryRepository = FamilyMemoryTx &
	FamilyMemoryReader & {
		initialize: () => Promise<void>;
		withTransaction: <T>(fn: (tx: FamilyMemoryTx) => Promise<T>) => Promise<T>;
		close: () => Promise<void>;
	};

function createStores(
	executor: SqlExecutor,
	nowIso: () => string,
): FamilyMemoryTx {
	return {
		...createMemberStore(executor, nowIso),
		...createSharedMemoryStore(executor, nowIso),
		...createMemberMemoryStore(executor, nowIso),
		...createEpisodeStore(executor, nowIso),
		...createSelfNoteStore(executor, nowIso),
		...createConsolidationQueueStore(executor, nowIso),
	};
}

/**
 * 指定された LibSQL URL または直列化済み共有 Client の家族記憶リポジトリを生成する。
 * 注入された Client の終了は呼出元が所有する。
 * 読み書き前に `initialize()` を実行してスキーマと PRAGMA を確定させること。
 */
export function createFamilyMemoryRepository({
	url,
	client: sharedClient,
	now = () => new Date().toISOString(),
}: ({ url: string; client?: never } | { url?: never; client: Client }) & {
	now?: () => string;
}): FamilyMemoryRepository {
	const client = sharedClient ?? createSerializedSqliteClient(url);
	const direct = createStores(client, now);
	let initialized = false;

	const initialize = async (): Promise<void> => {
		if (initialized) return;
		await initializeFamilyMemorySchema(client);
		initialized = true;
	};

	const withTransaction = async <T>(
		fn: (tx: FamilyMemoryTx) => Promise<T>,
	): Promise<T> => {
		const transaction = await client.transaction("write");
		try {
			const txStores = createStores(transaction, now);
			const result = await fn(txStores);
			await transaction.commit();
			return result;
		} catch (error) {
			if (!transaction.closed) {
				await transaction.rollback();
			}
			throw error;
		} finally {
			transaction.close();
		}
	};

	const close = async (): Promise<void> => {
		if (!sharedClient && !client.closed) {
			client.close();
		}
	};

	// 本体テーブルと FTS5 の同期を伴う書き込みは単一トランザクションで原子性を保つ。
	return {
		initialize,
		withTransaction,
		close,
		upsertMember: (input) => withTransaction((tx) => tx.upsertMember(input)),
		getMember: direct.getMember,
		listMembers: direct.listMembers,
		deleteMember: (userId) => withTransaction((tx) => tx.deleteMember(userId)),
		createSharedMemory: (input) =>
			withTransaction((tx) => tx.createSharedMemory(input)),
		getSharedMemory: direct.getSharedMemory,
		listSharedMemories: direct.listSharedMemories,
		updateSharedMemory: (id, patch) =>
			withTransaction((tx) => tx.updateSharedMemory(id, patch)),
		deleteSharedMemory: (id) =>
			withTransaction((tx) => tx.deleteSharedMemory(id)),
		createMemberMemory: (input) =>
			withTransaction((tx) => tx.createMemberMemory(input)),
		getMemberMemory: direct.getMemberMemory,
		listMemberMemories: direct.listMemberMemories,
		listAllMemberMemories: direct.listAllMemberMemories,
		updateMemberMemory: (id, patch) =>
			withTransaction((tx) => tx.updateMemberMemory(id, patch)),
		deleteMemberMemory: (id) =>
			withTransaction((tx) => tx.deleteMemberMemory(id)),
		createEpisode: (input) => withTransaction((tx) => tx.createEpisode(input)),
		getEpisode: direct.getEpisode,
		listEpisodes: direct.listEpisodes,
		updateEpisode: (id, patch) =>
			withTransaction((tx) => tx.updateEpisode(id, patch)),
		deleteEpisode: (id) => withTransaction((tx) => tx.deleteEpisode(id)),
		searchEpisodes: direct.searchEpisodes,
		createSelfNote: (input) =>
			withTransaction((tx) => tx.createSelfNote(input)),
		getSelfNote: direct.getSelfNote,
		listSelfNotes: direct.listSelfNotes,
		updateSelfNote: (id, patch) =>
			withTransaction((tx) => tx.updateSelfNote(id, patch)),
		deleteSelfNote: (id) => withTransaction((tx) => tx.deleteSelfNote(id)),
		searchFts: direct.searchFts,
		enqueueConsolidation: (input) =>
			withTransaction((tx) => tx.enqueueConsolidation(input)),
		listConsolidationQueue: direct.listConsolidationQueue,
		updateConsolidationStatus: (id, status, options) =>
			withTransaction((tx) =>
				tx.updateConsolidationStatus(id, status, options),
			),
	};
}
