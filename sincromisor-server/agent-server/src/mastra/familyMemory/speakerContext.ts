/**
 * HTTP ヘッダーから話者情報（ID・表示名・ロール）を正規化し、非同期実行コンテキストへ伝播する。
 *
 * 未指定または形式不正の識別子は既定ユーザー `local-default` へ落とし、
 * 将来の Passkey 認証・ロール連携でも同じコンテキスト境界をそのまま利用できる構成にする。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
	DEFAULT_SPEAKER_ID,
	type FamilyMemberRole,
	type FamilyMemoryReader,
	type SpeakerContext,
} from "./types.js";

const SPEAKER_ID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;
const SPEAKER_NAME_MAX_LENGTH = 64;
const CONTROL_CHARS_PATTERN = /[\u0000-\u001F\u007F]/g;

const speakerContextStorage = new AsyncLocalStorage<SpeakerContext>();

/**
 * 話者識別子を契約形式（英数字・`:`・`-`・`_` の 1〜64 文字）で検証し、
 * 未指定または不正値の場合は `local-default` を返す。
 */
export function normalizeSpeakerId(raw: string | undefined): string {
	if (raw === undefined) return DEFAULT_SPEAKER_ID;
	const trimmed = raw.trim();
	if (!SPEAKER_ID_PATTERN.test(trimmed)) return DEFAULT_SPEAKER_ID;
	return trimmed;
}

/**
 * 話者表示名を URL デコードおよび制御文字除去で安全正規化する。
 * 空文字や空白のみになった場合は `undefined` を返す。
 */
export function normalizeSpeakerName(
	raw: string | undefined,
): string | undefined {
	if (raw === undefined) return undefined;
	let decoded = raw;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		// 非 URL エンコードの直接 UTF-8 文字列や不正エスケープ列は生文字列として扱い、制御文字のみ除去する。
	}
	const sanitized = decoded
		.replace(CONTROL_CHARS_PATTERN, "")
		.trim()
		.slice(0, SPEAKER_NAME_MAX_LENGTH);
	return sanitized.length > 0 ? sanitized : undefined;
}

/**
 * 話者ロールを `admin` / `member` / `guest` へ正規化する。
 * 未指定または空値は既定の `member`、未知の非空値は安全側の `guest` とする。
 */
export function normalizeSpeakerRole(
	raw: string | undefined,
): FamilyMemberRole {
	if (raw === undefined) return "member";
	const normalized = raw.trim().toLowerCase();
	if (
		normalized === "admin" ||
		normalized === "guest" ||
		normalized === "member"
	)
		return normalized;
	return normalized ? "guest" : "member";
}

/**
 * HTTP リクエストヘッダーから `SpeakerContext` を組み立てる。
 * `X-Sincro-Speaker-Id` / `X-Sincro-Speaker-Name` / `X-Sincro-Speaker-Role` を解釈する。
 */
export function parseSpeakerHeaders(headers: Headers): SpeakerContext {
	const rawId = headers.get("x-sincro-speaker-id") ?? undefined;
	const rawName = headers.get("x-sincro-speaker-name") ?? undefined;
	const rawRole = headers.get("x-sincro-speaker-role") ?? undefined;
	const displayName = normalizeSpeakerName(rawName);
	return {
		userId: normalizeSpeakerId(rawId),
		...(displayName !== undefined ? { displayName } : {}),
		role: normalizeSpeakerRole(rawRole),
		...(rawRole?.trim() ? { roleFromHeader: true } : {}),
	};
}

/** ロールを省略した話者は登録済みゲストの制約を継承する。 */
export async function resolveSpeakerRole(
	speaker: SpeakerContext,
	repository: Pick<FamilyMemoryReader, "getMember">,
): Promise<SpeakerContext> {
	if (speaker.roleFromHeader || speaker.role === "guest") return speaker;
	const member = await repository.getMember(speaker.userId);
	return member?.role === "guest" ? { ...speaker, role: "guest" } : speaker;
}

/** 指定した話者コンテキストをバインドした状態で非同期処理を実行する。 */
export function runWithSpeakerContext<T>(
	speaker: SpeakerContext,
	fn: () => Promise<T>,
): Promise<T> {
	return speakerContextStorage.run(speaker, fn);
}

/**
 * 現在の非同期コンテキストに紐づく話者情報を返す。
 * コンテキスト外（Studio 直接実行や単体呼出等）では既定ローカル話者を返す。
 */
export function getCurrentSpeakerContext(): SpeakerContext {
	return (
		speakerContextStorage.getStore() ?? {
			userId: DEFAULT_SPEAKER_ID,
			role: "member",
		}
	);
}
