/**
 * 記憶統合用 LLM へ渡すシステム指示と既存記憶・確定会話コンテキストを組み立てる。
 *
 * 既定の省 VRAM ローカル LLM（`--ctx-size 4096`）でも文脈長を超過しないよう、
 * 既存記憶の添付件数と文字数を有限に保ちつつ、更新・重複統合・削除に必要な既存 ID を明示する。
 */
import type {
	FamilyConsolidationQueueItem,
	FamilyEpisode,
	FamilyMember,
	FamilyMemberMemory,
	FamilySelfNote,
	FamilySharedMemory,
} from "./types.js";

/** OpenAI 互換 `/chat/completions` へ送る最小メッセージ表現。 */
export type ConsolidationChatMessage = {
	role: "system" | "user";
	content: string;
};

/** 記憶統合判断の参照用として LLM へ渡す既存記憶スナップショット。 */
export type ConsolidationExistingContext = {
	members: readonly FamilyMember[];
	sharedMemories: readonly FamilySharedMemory[];
	memberMemories: readonly FamilyMemberMemory[];
	episodes: readonly FamilyEpisode[];
	selfNotes: readonly FamilySelfNote[];
};

const SYSTEM_PROMPT = [
	"あなたは家族向け会話キャラクターの長期記憶整理担当です。",
	"確定した会話ログと既存記憶を確認し、記憶の追加・更新・重複統合・不要項目の削除を JSON パッチのみで返してください。",
	"ルール:",
	"- 出力は必ず JSON オブジェクト1つのみ。説明文は書かない。",
	'- 形式: {"operations": [...]}。変更が不要な場合は {"operations": []} を返す。',
	"- 既存記憶の更新・削除では必ず提示された id を正確に指定する。存在しない id を作らない。",
	"- 重複する記憶は1件へ内容を統合して update し、残りの重複 id を delete する。",
	"- 事実と矛盾・陳腐化した記憶は update または delete する。一時的な挨拶や雑談は記憶しない。",
	"- 人格の核（性格・口調）やユーザーの権限ロールは変更しない。",
	"- category は fact / event / rule / topic / preference / profile のいずれか、importance は 1〜5 の整数を使う。",
	"操作形式:",
	'- 追加(共有): {"op":"add","kind":"shared","category":"event","content":"...","importance":4}',
	'- 追加(メンバー): {"op":"add","kind":"member","user_id":"...","category":"preference","content":"...","importance":4}',
	'- 追加(エピソード): {"op":"add","kind":"episode","speaker_user_id":"...","summary":"...","keywords":"語1 語2"}',
	'- 追加(自己成長メモ): {"op":"add","kind":"self_note","content":"...","importance":3}',
	'- 更新(共有/メンバー): {"op":"update","kind":"shared|member","id":"...","category":"...","content":"...","importance":4}',
	'- 更新(エピソード): {"op":"update","kind":"episode","id":"...","summary":"...","keywords":"..."}',
	'- 更新(自己成長メモ): {"op":"update","kind":"self_note","id":"...","content":"...","importance":4}',
	'- 更新(プロフィール): {"op":"update","kind":"member_profile","user_id":"...","display_name":"...","nickname":"...","relationship":"..."}',
	'- 削除: {"op":"delete","kind":"shared|member|episode|self_note","id":"..."}',
].join("\n");

function formatMembers(members: readonly FamilyMember[]): string[] {
	if (members.length === 0) return ["- なし"];
	return members.map((member) => {
		const extras = [
			member.nickname ? `呼び方:${member.nickname}` : undefined,
			member.relationship ? `関係:${member.relationship}` : undefined,
		].filter((part): part is string => part !== undefined);
		const suffix = extras.length > 0 ? ` (${extras.join(" / ")})` : "";
		return `- user_id=${member.userId} 名前=${member.displayName}${suffix}`;
	});
}

function formatSharedMemories(items: readonly FamilySharedMemory[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map(
		(item) =>
			`- id=${item.id} [${item.category},重要度:${item.importance}] ${item.content}`,
	);
}

function formatMemberMemories(items: readonly FamilyMemberMemory[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map(
		(item) =>
			`- id=${item.id} user_id=${item.userId} [${item.category},重要度:${item.importance}] ${item.content}`,
	);
}

function formatEpisodes(items: readonly FamilyEpisode[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map((item) => {
		const keywords = item.keywords ? ` キーワード:${item.keywords}` : "";
		return `- id=${item.id} speaker=${item.speakerUserId} 日時=${item.occurredAt.slice(0, 10)} ${item.summary}${keywords}`;
	});
}

function formatSelfNotes(items: readonly FamilySelfNote[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map(
		(item) => `- id=${item.id} [重要度:${item.importance}] ${item.content}`,
	);
}

function formatQueueItems(
	items: readonly FamilyConsolidationQueueItem[],
): string[] {
	return items.map(
		(item, index) =>
			`[${index + 1}] session_id=${item.sessionId} user_id=${item.userId} at=${item.committedAt}\nユーザー: ${item.userText}\nキャラクター: ${item.assistantText}`,
	);
}

/** 既存記憶スナップショットと未処理確定発話から記憶統合用メッセージ列を構築する。 */
export function buildConsolidationMessages(
	queueItems: readonly FamilyConsolidationQueueItem[],
	context: ConsolidationExistingContext,
): ConsolidationChatMessage[] {
	const userContent = [
		"## 登録済み家族メンバー",
		...formatMembers(context.members),
		"",
		"## 既存の家族共有記憶",
		...formatSharedMemories(context.sharedMemories),
		"",
		"## 既存のメンバー記憶",
		...formatMemberMemories(context.memberMemories),
		"",
		"## 既存のエピソード記憶",
		...formatEpisodes(context.episodes),
		"",
		"## 既存の自己成長メモ",
		...formatSelfNotes(context.selfNotes),
		"",
		"## 未処理の確定会話ログ",
		...formatQueueItems(queueItems),
	].join("\n");

	return [
		{ role: "system", content: SYSTEM_PROMPT },
		{ role: "user", content: userContent },
	];
}
