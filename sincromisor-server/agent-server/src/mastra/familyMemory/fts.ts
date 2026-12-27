/**
 * LibSQL の FTS5（`unicode61`）で日本語と英数字の双方を検索可能にするトークナイザと同期操作を提供する。
 *
 * 標準の `unicode61` は日本語を空白区切りしないため、非 ASCII 連続文字列へ 2-gram を展開して格納し、
 * クエリ側も同じ規則で安全にダブルクオート囲みの OR 式へ変換する。
 */
import type { InArgs, ResultSet } from "@libsql/client";
import type { FtsSourceType } from "./types.js";

/** LibSQL のクライアントとトランザクションが共通で満たす SQL 実行境界。 */
export type SqlExecutor = {
	execute: (statement: { sql: string; args?: InArgs }) => Promise<ResultSet>;
};

const ASCII_WORD_PATTERN = /[A-Za-z0-9_]+/g;
// ひらがな・カタカナ・漢字・長音符の連続塊を抽出し、句読点や記号を除外する。
const CJK_RUN_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu;
const MAX_QUERY_TOKENS = 32;

function extractTokens(text: string): string[] {
	const tokens = new Set<string>();
	const asciiMatches = text.match(ASCII_WORD_PATTERN) ?? [];
	for (const word of asciiMatches) {
		const lowered = word.toLowerCase();
		if (lowered.length > 0) tokens.add(lowered);
	}
	const cjkMatches = text.match(CJK_RUN_PATTERN) ?? [];
	for (const run of cjkMatches) {
		const chars = Array.from(run);
		if (chars.length === 1) {
			tokens.add(chars[0]);
			continue;
		}
		if (chars.length <= 16) tokens.add(run);
		for (let i = 0; i < chars.length - 1; i++) {
			tokens.add(`${chars[i]}${chars[i + 1]}`);
		}
	}
	return [...tokens];
}

/**
 * 本文・キーワードを FTS5 インデックス格納用のスペース区切りトークン列へ変換する。
 */
export function tokenizeForFts(text: string): string {
	return extractTokens(text).join(" ");
}

/**
 * 任意のユーザー発話・検索語から、FTS5 構文エラーを起こさない `MATCH` クエリ式を生成する。
 * 有効な検索語が1件も抽出できない場合は `undefined` を返す。
 */
export function buildFtsMatchQuery(query: string): string | undefined {
	const tokens = extractTokens(query).slice(0, MAX_QUERY_TOKENS);
	if (tokens.length === 0) return undefined;
	return tokens
		.map((token) => `"${token.replaceAll('"', '""')}"`)
		.join(" OR ");
}

/**
 * 指定レコードの FTS5 索引を置換登録する。同一トランザクション内で呼ぶことを前提とする。
 */
export async function upsertFtsEntry(
	executor: SqlExecutor,
	entry: {
		recordId: string;
		sourceType: FtsSourceType;
		userId?: string;
		content: string;
		keywords?: string;
	},
): Promise<void> {
	await deleteFtsEntry(executor, entry.sourceType, entry.recordId);
	await executor.execute({
		sql: `INSERT INTO family_memory_fts (record_id, source_type, user_id, content, keywords)
		      VALUES (?, ?, ?, ?, ?)`,
		args: [
			entry.recordId,
			entry.sourceType,
			entry.userId ?? "",
			tokenizeForFts(entry.content),
			tokenizeForFts(entry.keywords ?? ""),
		],
	});
}

/**
 * 指定レコードの FTS5 索引を即座に削除する。論理削除・物理削除の両方から呼ばれる。
 */
export async function deleteFtsEntry(
	executor: SqlExecutor,
	sourceType: FtsSourceType,
	recordId: string,
): Promise<void> {
	await executor.execute({
		sql: `DELETE FROM family_memory_fts WHERE source_type = ? AND record_id = ?`,
		args: [sourceType, recordId],
	});
}
