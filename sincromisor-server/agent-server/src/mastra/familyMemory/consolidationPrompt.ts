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

// 既定の4096トークンから出力1024とチャットテンプレート128を予約する。
export const CONSOLIDATION_OUTPUT_TOKENS = 1024;
export const CONSOLIDATION_INPUT_BUDGET =
	4096 - CONSOLIDATION_OUTPUT_TOKENS - 128;
const MAX_ITEM_CHARS = 240;
const MAX_ITEM_BYTES = 240;

// UTF-8バイト数をトークン数の保守的な上限として使う。文字列を途中のUTF-8位置で切らない。
function boundedText(text: string, bytes = MAX_ITEM_BYTES): string {
	let result = "";
	let remaining = bytes;
	for (const char of Array.from(text).slice(0, MAX_ITEM_CHARS)) {
		remaining -= Buffer.byteLength(char);
		if (remaining < 0) break;
		result += char;
	}
	return result;
}

/** チャットテンプレートの予約分を除く入力予算の使用量を返す。 */
export function consolidationInputSize(
	messages: readonly ConsolidationChatMessage[],
): number {
	return messages.reduce(
		(total, message) => total + Buffer.byteLength(message.content),
		0,
	);
}

function formatMembers(members: readonly FamilyMember[]): string[] {
	if (members.length === 0) return ["- なし"];
	return members.map((member) => {
		const extras = [
			member.nickname
				? `呼び方:${boundedText(member.nickname, 64)}`
				: undefined,
			member.relationship
				? `関係:${boundedText(member.relationship, 64)}`
				: undefined,
		].filter((part): part is string => part !== undefined);
		const suffix = extras.length > 0 ? ` (${extras.join(" / ")})` : "";
		return `- user_id=${member.userId} 名前=${boundedText(member.displayName, 96)}${suffix}`;
	});
}

function formatSharedMemories(items: readonly FamilySharedMemory[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map(
		(item) =>
			`- id=${item.id} [${item.category},重要度:${item.importance}] ${boundedText(item.content)}`,
	);
}

function formatMemberMemories(items: readonly FamilyMemberMemory[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map(
		(item) =>
			`- id=${item.id} user_id=${item.userId} [${item.category},重要度:${item.importance}] ${boundedText(item.content)}`,
	);
}

function formatEpisodes(items: readonly FamilyEpisode[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map((item) => {
		const keywords = item.keywords
			? ` キーワード:${boundedText(item.keywords, 80)}`
			: "";
		return `- id=${item.id} speaker=${item.speakerUserId} 日時=${item.occurredAt.slice(0, 10)} ${boundedText(item.summary)}${keywords}`;
	});
}

function formatSelfNotes(items: readonly FamilySelfNote[]): string[] {
	if (items.length === 0) return ["- なし"];
	return items.map(
		(item) =>
			`- id=${item.id} [重要度:${item.importance}] ${boundedText(item.content)}`,
	);
}

function formatQueueItems(
	items: readonly FamilyConsolidationQueueItem[],
): string[] {
	return items.map(
		(item, index) =>
			`[${index + 1}] session_id=${boundedText(item.sessionId, 64)} user_id=${item.userId} at=${item.committedAt.slice(0, 25)}\nユーザー: ${boundedText(item.userText, 180)}\nキャラクター: ${boundedText(item.assistantText, 180)}`,
	);
}

/** 予算内の確定発話だけを選び、残りの予算に既存記憶を優先度順に追加する。 */
export function buildConsolidationMessages(
	queueItems: readonly FamilyConsolidationQueueItem[],
	context: ConsolidationExistingContext,
): {
	messages: ConsolidationChatMessage[];
	queueItems: readonly FamilyConsolidationQueueItem[];
} {
	const header = "## 未処理の確定会話ログ";
	const queueLines: string[] = [];
	const contextLines: string[] = [];
	const render = (): ConsolidationChatMessage[] => [
		{ role: "system", content: SYSTEM_PROMPT },
		{
			role: "user",
			content: [header, ...queueLines, ...contextLines].join("\n"),
		},
	];
	const hasContext = Object.values(context).some((items) => items.length > 0);
	// 既存記憶があれば少なくとも短いプロフィールと記憶IDを添付できる余裕を残す。
	const queueBudget = CONSOLIDATION_INPUT_BUDGET - (hasContext ? 200 : 0);
	for (const line of formatQueueItems(queueItems)) {
		queueLines.push(line);
		if (consolidationInputSize(render()) > queueBudget) {
			queueLines.pop();
			break;
		}
	}
	if (queueItems.length > 0 && queueLines.length === 0) {
		throw new Error("Consolidation input budget cannot fit one bounded turn");
	}
	const sections: Array<[string, string[]]> = [
		["## 登録済み家族メンバー", formatMembers(context.members)],
		["## 既存の家族共有記憶", formatSharedMemories(context.sharedMemories)],
		[
			"## 既存のメンバー記憶",
			formatMemberMemories(
				[...context.memberMemories].sort((a, b) => b.importance - a.importance),
			),
		],
		["## 既存のエピソード記憶", formatEpisodes(context.episodes)],
		["## 既存の自己成長メモ", formatSelfNotes(context.selfNotes)],
	];
	for (const [heading, lines] of sections) {
		if (lines[0] === "- なし") continue;
		const before = contextLines.length;
		contextLines.push(heading);
		for (const line of lines) {
			contextLines.push(line);
			if (consolidationInputSize(render()) > CONSOLIDATION_INPUT_BUDGET) {
				contextLines.pop();
				break;
			}
		}
		if (contextLines.length === before + 1) contextLines.pop();
	}
	return {
		messages: render(),
		queueItems: queueItems.slice(0, queueLines.length),
	};
}
