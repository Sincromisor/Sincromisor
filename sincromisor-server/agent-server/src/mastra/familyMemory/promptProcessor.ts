/**
 * 家族キャラクターの会話開始時に、長期記憶スナップショットを読み取り専用でシステムコンテキストへ注入する。
 *
 * - 応答中の記憶書き込みは行わない（ツール呼び出しによる遅延や小型モデルの暴走を防ぐため）。
 * - 記憶読み取り障害時は構造化ログへ失敗原因を記録したうえで空記憶として通常会話を継続する。
 * - 構造化ログには件数・推定トークン数・所要時間・検証済み話者 ID のみを出し、記憶本文は一切出力しない。
 */
import type { InputProcessor } from "@mastra/core/processors";
import { MASTRA_THREAD_ID_KEY } from "@mastra/core/request-context";
import type { PinoLogger } from "@mastra/loggers";
import { failureFields } from "../failureDiagnostics.js";
import { conversationId } from "../logging.js";
import { buildFamilyMemorySnapshot } from "./promptSnapshot.js";
import {
	getCurrentSpeakerContext,
	resolveSpeakerRole,
} from "./speakerContext.js";
import type { FamilyMemoryReader } from "./types.js";

const SYSTEM_MESSAGE_TAG = "family-memory";
// 予算内スナップショット組み立て用に各層から読み取る上限件数。
// トークン予算（既定 512）を超える分は snapshot 生成側で優先度順に切り詰める。
const MEMBER_MEMORY_FETCH_LIMIT = 12;
const SHARED_MEMORY_FETCH_LIMIT = 12;
const SELF_NOTE_FETCH_LIMIT = 8;
const RELATED_EPISODE_FETCH_LIMIT = 5;

function threadFields(thread: unknown): Record<string, string> {
	const session = conversationId({ memory: { thread } });
	return session
		? { session_id: session, thread_id: `sincromisor:${session}` }
		: {};
}

/**
 * 家族記憶の同期読み取り注入を行う Mastra 入力プロセッサを生成する。
 */
export function createFamilyMemoryInputProcessor({
	repository,
	tokenBudget,
	logger,
}: {
	repository: FamilyMemoryReader;
	tokenBudget: number;
	logger: PinoLogger;
}): InputProcessor {
	return {
		id: "family-memory-prompt-injector",
		async processInput({ messageList, requestContext }) {
			const started = performance.now();
			let speaker = getCurrentSpeakerContext();
			const thread = requestContext?.get(MASTRA_THREAD_ID_KEY);
			const ids = threadFields(thread);
			const latestUserContent = messageList.getLatestUserContent() ?? undefined;

			// 同一 messageList 再利用時に旧スナップショットが重複しないよう先に消去する。
			messageList.clearSystemMessages(SYSTEM_MESSAGE_TAG);

			try {
				speaker = await resolveSpeakerRole(speaker, repository);
				const isGuest = speaker.role === "guest";
				const [
					currentMember,
					currentMemberMemories,
					allMembers,
					sharedMemories,
					selfNotes,
					relatedEpisodes,
				] = await Promise.all([
					isGuest
						? Promise.resolve(undefined)
						: repository.getMember(speaker.userId),
					isGuest
						? Promise.resolve([])
						: repository.listMemberMemories(
								speaker.userId,
								MEMBER_MEMORY_FETCH_LIMIT,
							),
					isGuest ? Promise.resolve([]) : repository.listMembers(),
					repository.listSharedMemories(SHARED_MEMORY_FETCH_LIMIT),
					isGuest
						? Promise.resolve([])
						: repository.listSelfNotes(SELF_NOTE_FETCH_LIMIT),
					!isGuest && latestUserContent
						? repository.searchEpisodes(
								latestUserContent,
								RELATED_EPISODE_FETCH_LIMIT,
							)
						: Promise.resolve([]),
				]);

				const otherMembers = allMembers.filter(
					(member) => member.userId !== speaker.userId,
				);
				const snapshot = buildFamilyMemorySnapshot(
					{
						speaker,
						currentMember,
						currentMemberMemories,
						otherMembers,
						sharedMemories,
						selfNotes,
						relatedEpisodes,
					},
					tokenBudget,
				);
				if (snapshot.text.length > 0) {
					messageList.addSystem(snapshot.text, SYSTEM_MESSAGE_TAG);
				}
				logger.info("Family memory injected", {
					event: "family_memory_inject",
					outcome: "success",
					speaker_id: speaker.userId,
					injected_count: snapshot.injectedCount,
					estimated_tokens: snapshot.estimatedTokens,
					duration_ms: performance.now() - started,
					...ids,
				});
			} catch (error) {
				// 記憶読み取り障害で通常会話自体を停止させず、空記憶フォールバックとして継続する。
				logger.warn("Family memory injection failed", {
					event: "family_memory_inject",
					outcome: "fallback_empty",
					speaker_id: speaker.userId,
					injected_count: 0,
					estimated_tokens: 0,
					...failureFields(error),
					...ids,
					duration_ms: performance.now() - started,
				});
			}
			return messageList;
		},
	};
}
