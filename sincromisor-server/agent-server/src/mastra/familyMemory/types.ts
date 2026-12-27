/**
 * 家族キャラクター長期記憶（4層モデル・FTS5検索・非同期統合キュー）のドメイン型と定数を定義する。
 *
 * アプリケーション内部では欠損値を `undefined` で統一し、日時はすべて UTC ISO8601 文字列で扱う。
 * DB 境界の `null` 変換は `rowMappers.ts` が担当する。
 */

/** 認証未導入時や不正ヘッダー指定時に使用する既定の話者識別子。 */
export const DEFAULT_SPEAKER_ID = "local-default" as const;

/** 話者ロールの許可値一覧。将来の Passkey 認証・認可境界と同じ語彙を使う。 */
export const FAMILY_MEMBER_ROLES = ["admin", "member", "guest"] as const;

/** 家族メンバーおよび会話話者の権限ロール。 */
export type FamilyMemberRole = (typeof FAMILY_MEMBER_ROLES)[number];

/** 家族共有記憶・メンバー記憶で標準的に使うカテゴリ種別。 */
export const FAMILY_MEMORY_CATEGORIES = [
	"fact",
	"event",
	"rule",
	"topic",
	"preference",
	"profile",
] as const;

/** FTS5 索引へ登録する記憶レコードの種別。 */
export const FTS_SOURCE_TYPES = [
	"shared",
	"member",
	"episode",
	"self_note",
] as const;

/** FTS5 検索結果が参照する記憶テーブル種別。 */
export type FtsSourceType = (typeof FTS_SOURCE_TYPES)[number];

/** 非同期統合キューの処理状態。 */
export const CONSOLIDATION_QUEUE_STATUSES = [
	"pending",
	"processing",
	"done",
	"skipped",
	"failed",
] as const;

/** 非同期統合キューの現在状態。 */
export type ConsolidationQueueStatus =
	(typeof CONSOLIDATION_QUEUE_STATUSES)[number];

/** 記憶重要度の下限・上限。1（低）〜5（高）の整数で保持する。 */
export const MEMORY_IMPORTANCE_MIN = 1 as const;
export const MEMORY_IMPORTANCE_MAX = 5 as const;

/** 記憶スナップショットのプロンプト注入トークン予算の既定値。 */
export const DEFAULT_MEMORY_PROMPT_TOKEN_BUDGET = 512 as const;

/** 確定発話から非同期記憶統合を開始する無発話待機秒数の既定値。 */
export const DEFAULT_MEMORY_IDLE_SECONDS = 45 as const;

/** リクエスト境界で正規化された現在の話者情報。 */
export type SpeakerContext = {
	userId: string;
	displayName?: string;
	role: FamilyMemberRole;
	/** 未指定のロールは登録済みプロフィールで補う。 */
	roleFromHeader?: boolean;
};

/** 第3層: 家族メンバーのプロフィールと関係性。不変の `userId` を主キーとする。 */
export type FamilyMember = {
	userId: string;
	displayName: string;
	nickname?: string;
	relationship?: string;
	role: FamilyMemberRole;
	createdAt: string;
	updatedAt: string;
};

/** 家族メンバーの登録・更新入力。 */
export type UpsertFamilyMemberInput = {
	userId: string;
	displayName: string;
	nickname?: string;
	relationship?: string;
	role?: FamilyMemberRole;
};

/** 第2層: 家族全員で共有する出来事・予定・ルール・話題。 */
export type FamilySharedMemory = {
	id: string;
	category: string;
	content: string;
	importance: number;
	sourceSessionId?: string;
	createdAt: string;
	updatedAt: string;
	deletedAt?: string;
};

/** 家族共有記憶の新規作成入力。 */
export type CreateSharedMemoryInput = {
	id?: string;
	category: string;
	content: string;
	importance: number;
	sourceSessionId?: string;
};

/** 家族共有記憶の部分更新入力。 */
export type UpdateSharedMemoryInput = {
	category?: string;
	content?: string;
	importance?: number;
};

/** 第3層: 特定メンバーに紐づく好み・近況・個人記憶（家族間共有可）。 */
export type FamilyMemberMemory = {
	id: string;
	userId: string;
	category: string;
	content: string;
	importance: number;
	sourceSessionId?: string;
	createdAt: string;
	updatedAt: string;
	deletedAt?: string;
};

/** メンバー記憶の新規作成入力。 */
export type CreateMemberMemoryInput = {
	id?: string;
	userId: string;
	category: string;
	content: string;
	importance: number;
	sourceSessionId?: string;
};

/** メンバー記憶の部分更新入力。 */
export type UpdateMemberMemoryInput = {
	category?: string;
	content?: string;
	importance?: number;
};

/** 第4層: 日付付き会話要約（エピソード記憶）。 */
export type FamilyEpisode = {
	id: string;
	sessionId: string;
	speakerUserId: string;
	occurredAt: string;
	summary: string;
	keywords: string;
	createdAt: string;
	deletedAt?: string;
};

/** エピソード記憶の新規作成入力。 */
export type CreateEpisodeInput = {
	id?: string;
	sessionId: string;
	speakerUserId: string;
	occurredAt?: string;
	summary: string;
	keywords?: string;
};

/** エピソード記憶の部分更新入力。 */
export type UpdateEpisodeInput = {
	summary?: string;
	keywords?: string;
	occurredAt?: string;
};

/** 第4層: キャラクター自身の関心・学び・変化を保持する自己成長メモ。 */
export type FamilySelfNote = {
	id: string;
	content: string;
	importance: number;
	createdAt: string;
	updatedAt: string;
	deletedAt?: string;
};

/** 自己成長メモの新規作成入力。 */
export type CreateSelfNoteInput = {
	id?: string;
	content: string;
	importance: number;
};

/** 自己成長メモの部分更新入力。 */
export type UpdateSelfNoteInput = {
	content?: string;
	importance?: number;
};

/** FTS5 検索のヒット1件。`rank` は bm25 の値で小さいほど関連度が高い。 */
export type FamilyMemoryFtsHit = {
	recordId: string;
	sourceType: FtsSourceType;
	userId?: string;
	rank: number;
};

/** FTS5 検索の絞り込み条件。 */
export type SearchFtsOptions = {
	sourceTypes?: readonly FtsSourceType[];
	userId?: string;
	category?: string;
	limit?: number;
};

/** 非同期記憶統合キューの確定発話ペア。 */
export type FamilyConsolidationQueueItem = {
	id: string;
	sessionId: string;
	userId: string;
	userText: string;
	assistantText: string;
	committedAt: string;
	status: ConsolidationQueueStatus;
	retryCount: number;
	processedAt?: string;
};

/** 非同期統合キューへの新規追記入力。 */
export type EnqueueConsolidationInput = {
	id?: string;
	sessionId: string;
	userId: string;
	userText: string;
	assistantText: string;
	committedAt?: string;
};

/** プロンプトへ注入する読み取り専用スナップショットの構築結果。 */
export type FamilyMemorySnapshot = {
	text: string;
	speakerId: string;
	injectedCount: number;
	estimatedTokens: number;
	counts: {
		speakerProfile: number;
		memberMemories: number;
		sharedMemories: number;
		otherMembers: number;
		selfNotes: number;
		episodes: number;
	};
};

/** 同期プロンプト注入が依存する読み取り専用リポジトリ境界。 */
export type FamilyMemoryReader = {
	getMember: (userId: string) => Promise<FamilyMember | undefined>;
	listMembers: () => Promise<FamilyMember[]>;
	listSharedMemories: (limit?: number) => Promise<FamilySharedMemory[]>;
	listMemberMemories: (
		userId: string,
		limit?: number,
	) => Promise<FamilyMemberMemory[]>;
	listSelfNotes: (limit?: number) => Promise<FamilySelfNote[]>;
	searchEpisodes: (query: string, limit?: number) => Promise<FamilyEpisode[]>;
};
