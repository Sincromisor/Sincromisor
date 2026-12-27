/**
 * 単一 LibSQL 上に家族キャラクター長期記憶スキーマ・FTS5 仮想テーブル・非同期統合キューを初期化する。
 *
 * 既存の Mastra テーブル（`mastra_*`）と名前空間を分離し、全 DDL を冪等（`IF NOT EXISTS`）に実行する。
 */
import type { Client } from "@libsql/client";

const SCHEMA_STATEMENTS = [
	`CREATE TABLE IF NOT EXISTS family_members (
		user_id TEXT PRIMARY KEY,
		display_name TEXT NOT NULL,
		nickname TEXT,
		relationship TEXT,
		role TEXT NOT NULL DEFAULT 'member',
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS family_shared_memories (
		id TEXT PRIMARY KEY,
		category TEXT NOT NULL,
		content TEXT NOT NULL,
		importance INTEGER NOT NULL,
		source_session_id TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		deleted_at TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS family_member_memories (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES family_members(user_id) ON DELETE CASCADE,
		category TEXT NOT NULL,
		content TEXT NOT NULL,
		importance INTEGER NOT NULL,
		source_session_id TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		deleted_at TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS family_episodes (
		id TEXT PRIMARY KEY,
		session_id TEXT NOT NULL,
		speaker_user_id TEXT NOT NULL,
		occurred_at TEXT NOT NULL,
		summary TEXT NOT NULL,
		keywords TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL,
		deleted_at TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS family_self_notes (
		id TEXT PRIMARY KEY,
		content TEXT NOT NULL,
		importance INTEGER NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		deleted_at TEXT
	)`,
	`CREATE VIRTUAL TABLE IF NOT EXISTS family_memory_fts USING fts5(
		record_id UNINDEXED,
		source_type UNINDEXED,
		user_id UNINDEXED,
		content,
		keywords,
		tokenize='unicode61'
	)`,
	`CREATE TABLE IF NOT EXISTS family_consolidation_queue (
		id TEXT PRIMARY KEY,
		session_id TEXT NOT NULL,
		user_id TEXT NOT NULL,
		user_text TEXT NOT NULL,
		assistant_text TEXT NOT NULL,
		committed_at TEXT NOT NULL,
		status TEXT NOT NULL DEFAULT 'pending',
		retry_count INTEGER NOT NULL DEFAULT 0,
		processed_at TEXT
	)`,
	`CREATE INDEX IF NOT EXISTS idx_family_shared_active
		ON family_shared_memories (deleted_at, importance DESC, updated_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_family_member_mem_active
		ON family_member_memories (user_id, deleted_at, importance DESC, updated_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_family_episodes_active
		ON family_episodes (deleted_at, occurred_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_family_self_notes_active
		ON family_self_notes (deleted_at, importance DESC, updated_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_family_queue_status
		ON family_consolidation_queue (status, committed_at ASC)`,
] as const;

/**
 * ローカル SQLite の WAL・ロック待機・外部キー制約を有効化したうえで、
 * 家族記憶の全テーブルとインデックスを冪等に作成する。
 */
export async function initializeFamilyMemorySchema(
	client: Client,
): Promise<void> {
	await client.execute("PRAGMA journal_mode = WAL");
	await client.execute("PRAGMA busy_timeout = 5000");
	await client.execute("PRAGMA foreign_keys = ON");
	// Client 注入時は LibSQLStore が自身のローカル PRAGMA を適用しないため、ここで同じ設定を与える。
	await client.execute("PRAGMA synchronous = NORMAL");
	await client.execute("PRAGMA temp_store = MEMORY");
	await client.execute("PRAGMA cache_size = -16000");
	await client.execute("PRAGMA mmap_size = 134217728");
	for (const sql of SCHEMA_STATEMENTS) {
		await client.execute(sql);
	}
}
