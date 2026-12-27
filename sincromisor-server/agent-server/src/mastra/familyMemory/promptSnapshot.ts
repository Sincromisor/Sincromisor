/**
 * 家族キャラクター用の長期記憶スナップショットを、優先度順かつトークン予算内で決定論的に組み立てる。
 *
 * 外部 I/O を持たない純粋計算として切り出し、話者切替・優先度切り詰め・ロール制限を単体検証しやすくしている。
 * 優先度順:
 *   1. 現在の話者プロフィールと現在話者の上位メンバー記憶
 *   2. 重要度の高い家族共有記憶と他メンバーの要約（家族構成）
 *   3. キャラクターの自己成長メモ
 *   4. 発話文による FTS5 関連エピソード記憶
 */
import type {
	FamilyEpisode,
	FamilyMember,
	FamilyMemberMemory,
	FamilyMemorySnapshot,
	FamilySelfNote,
	FamilySharedMemory,
	SpeakerContext,
} from "./types.js";

/** スナップショット生成へ渡す読み取り済み記憶の集合。 */
export type FamilyMemorySnapshotInput = {
	speaker: SpeakerContext;
	currentMember?: FamilyMember;
	currentMemberMemories: readonly FamilyMemberMemory[];
	otherMembers: readonly FamilyMember[];
	sharedMemories: readonly FamilySharedMemory[];
	selfNotes: readonly FamilySelfNote[];
	relatedEpisodes: readonly FamilyEpisode[];
};

const SNAPSHOT_HEADER =
	"以下は家族キャラクターの長期記憶スナップショット（読み取り専用）です。会話の参考にし、自然に話してください。";

const ASCII_CODE_LIMIT = 0x7f;

/**
 * 日本語混在テキストのおおよそのトークン数を決定論的に推定する。
 * 小型ローカル LLM（Gemma 等）の文脈上限超過を防ぐため、非 ASCII 文字は 1 文字 = 1 トークン、
 * ASCII 文字は 4 文字 = 1 トークンの保守的な比率で切り上げる。
 */
export function estimateTokens(text: string): number {
	if (text.length === 0) return 0;
	let asciiCount = 0;
	let nonAsciiCount = 0;
	for (const char of text) {
		const codePoint = char.codePointAt(0) ?? 0;
		if (codePoint <= ASCII_CODE_LIMIT) asciiCount += 1;
		else nonAsciiCount += 1;
	}
	return Math.ceil(nonAsciiCount + asciiCount * 0.25);
}

function sanitizeInline(text: string): string {
	return text.replace(/[\r\n]+/g, " ").trim();
}

function formatMemberSummary(member: FamilyMember): string {
	const details: string[] = [];
	if (member.nickname)
		details.push(`呼び方: ${sanitizeInline(member.nickname)}`);
	if (member.relationship) {
		details.push(`関係: ${sanitizeInline(member.relationship)}`);
	}
	const name = sanitizeInline(member.displayName);
	return details.length > 0 ? `${name}（${details.join(" / ")}）` : name;
}

function formatSpeakerLine(
	speaker: SpeakerContext,
	currentMember: FamilyMember | undefined,
): string | undefined {
	if (speaker.role === "guest") {
		const guestLabel = speaker.displayName
			? sanitizeInline(speaker.displayName)
			: "ゲスト";
		return `- 話者: ${guestLabel}（ゲスト）`;
	}
	if (currentMember) {
		// 自動作成プロフィールのIDは会話で渡された表示名より優先しない。
		const member =
			currentMember.displayName === currentMember.userId && speaker.displayName
				? { ...currentMember, displayName: speaker.displayName }
				: currentMember;
		return `- 話者: ${formatMemberSummary(member)}`;
	}
	if (speaker.displayName) {
		return `- 話者: ${sanitizeInline(speaker.displayName)}`;
	}
	return undefined;
}

function formatEpisodeLine(episode: FamilyEpisode): string {
	const datePrefix = episode.occurredAt.slice(0, 10);
	return `- [${datePrefix}] ${sanitizeInline(episode.summary)}`;
}

function trimToTokenBudget(text: string, tokenBudget: number): string {
	if (tokenBudget <= 0) return "";
	if (estimateTokens(text) <= tokenBudget) return text;
	const chars = Array.from(text);
	let low = 0;
	let high = chars.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		const candidate = chars.slice(0, mid).join("");
		if (estimateTokens(candidate) <= tokenBudget) low = mid;
		else high = mid - 1;
	}
	return chars.slice(0, low).join("");
}

type SnapshotBuilderState = {
	sections: Map<string, string[]>;
	sectionOrder: string[];
	tokenBudget: number;
};

function renderState(state: SnapshotBuilderState): string {
	const blocks: string[] = [SNAPSHOT_HEADER];
	for (const heading of state.sectionOrder) {
		const lines = state.sections.get(heading);
		if (!lines || lines.length === 0) continue;
		blocks.push(`## ${heading}\n${lines.join("\n")}`);
	}
	return blocks.join("\n\n");
}

function tryAppendLine(
	state: SnapshotBuilderState,
	heading: string,
	line: string,
): boolean {
	const existing = state.sections.get(heading);
	if (existing) {
		existing.push(line);
	} else {
		state.sectionOrder.push(heading);
		state.sections.set(heading, [line]);
	}
	const rendered = renderState(state);
	if (estimateTokens(rendered) <= state.tokenBudget) {
		return true;
	}
	// 予算を超えた行は巻き戻し、優先度順の決定論的な切り詰めを保つ。
	const current = state.sections.get(heading);
	current?.pop();
	if (current && current.length === 0) {
		state.sections.delete(heading);
		const index = state.sectionOrder.lastIndexOf(heading);
		if (index >= 0) state.sectionOrder.splice(index, 1);
	}
	return false;
}

function appendItems(
	state: SnapshotBuilderState,
	heading: string,
	lines: readonly string[],
): number {
	let added = 0;
	for (const line of lines) {
		if (tryAppendLine(state, heading, line)) added += 1;
	}
	return added;
}

/**
 * 読み取り済み家族記憶を優先度順に並べ、指定されたトークン予算へ収まるスナップショットを生成する。
 * 注入対象が0件の場合は空文字列を返し、不要なシステムメッセージを増やさない。
 */
export function buildFamilyMemorySnapshot(
	input: FamilyMemorySnapshotInput,
	tokenBudget: number,
): FamilyMemorySnapshot {
	const isGuest = input.speaker.role === "guest";
	const state: SnapshotBuilderState = {
		sections: new Map(),
		sectionOrder: [],
		tokenBudget,
	};

	// 優先度 1: 現在の話者プロフィールと現在話者の上位メンバー記憶
	const speakerLine = formatSpeakerLine(
		input.speaker,
		isGuest ? undefined : input.currentMember,
	);
	const speakerProfile = speakerLine
		? appendItems(state, "現在の話者", [speakerLine])
		: 0;
	const memberMemories = isGuest
		? 0
		: appendItems(
				state,
				"現在の話者",
				input.currentMemberMemories.map(
					(memory) =>
						`- [${sanitizeInline(memory.category)}] ${sanitizeInline(memory.content)}`,
				),
			);

	// 優先度 2: 重要度の高い家族共有記憶と他メンバーの要約（ゲストは共有記憶のみ参照）
	const sharedMemories = appendItems(
		state,
		"家族の共有記憶",
		input.sharedMemories.map(
			(memory) =>
				`- [${sanitizeInline(memory.category)}] ${sanitizeInline(memory.content)}`,
		),
	);
	const otherMembers = isGuest
		? 0
		: appendItems(
				state,
				"ほかの家族メンバー",
				input.otherMembers.map((member) => `- ${formatMemberSummary(member)}`),
			);

	// 優先度 3・4: 自己成長メモと FTS5 関連エピソード記憶（ゲスト時は非公開）
	const selfNotes = isGuest
		? 0
		: appendItems(
				state,
				"自分のメモ・学び",
				input.selfNotes.map((note) => `- ${sanitizeInline(note.content)}`),
			);
	const episodes = isGuest
		? 0
		: appendItems(
				state,
				"関連する思い出",
				input.relatedEpisodes.map(formatEpisodeLine),
			);

	const counts = {
		speakerProfile,
		memberMemories,
		sharedMemories,
		otherMembers,
		selfNotes,
		episodes,
	};
	const injectedCount =
		speakerProfile +
		memberMemories +
		sharedMemories +
		otherMembers +
		selfNotes +
		episodes;
	if (injectedCount === 0) {
		return {
			text: "",
			speakerId: input.speaker.userId,
			injectedCount: 0,
			estimatedTokens: 0,
			counts,
		};
	}
	const text = trimToTokenBudget(renderState(state), tokenBudget);
	return {
		text,
		speakerId: input.speaker.userId,
		injectedCount,
		estimatedTokens: estimateTokens(text),
		counts,
	};
}
