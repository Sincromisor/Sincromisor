/**
 * 家族記憶レコードの作成・更新・検索に共通する境界制約を検証する。
 * 不正な重要度・空本文・不正件数上限を DB 書き込み前に明示エラーで拒否する。
 */
import { MEMORY_IMPORTANCE_MAX, MEMORY_IMPORTANCE_MIN } from "./types.js";

const DEFAULT_QUERY_LIMIT = 50;
const MAX_QUERY_LIMIT = 500;

/** 重要度が 1〜5 の整数であることを検証する。 */
export function assertValidImportance(importance: number): number {
	if (
		!Number.isInteger(importance) ||
		importance < MEMORY_IMPORTANCE_MIN ||
		importance > MEMORY_IMPORTANCE_MAX
	) {
		throw new RangeError(
			`Memory importance must be an integer between ${MEMORY_IMPORTANCE_MIN} and ${MEMORY_IMPORTANCE_MAX}`,
		);
	}
	return importance;
}

/** 必須文字列が空白のみでないことを検証し、前後空白を除いた文字列を返す。 */
export function assertNonEmptyText(value: string, fieldName: string): string {
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new RangeError(`${fieldName} must not be empty`);
	}
	return trimmed;
}

/** 一覧・検索の取得件数上限を安全な正の整数へ正規化する。 */
export function normalizeQueryLimit(limit: number | undefined): number {
	if (limit === undefined) return DEFAULT_QUERY_LIMIT;
	if (!Number.isInteger(limit) || limit < 1) {
		throw new RangeError("Query limit must be a positive integer");
	}
	return Math.min(limit, MAX_QUERY_LIMIT);
}
