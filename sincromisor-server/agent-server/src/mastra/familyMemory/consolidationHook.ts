/**
 * `streamMemory.ts` が確定コミットした会話メッセージ群から発話ペアを抽出し、
 * `family_consolidation_queue` へ安全に追記するフックを提供する。
 *
 * 発話取消・投機破棄・ストリーム異常終了では呼ばれないため、未確定発話がキューへ混入しない。
 * また、`guest` ロールの会話は共有記憶の参照のみとし、キューへの書き込みを行わない。
 */
import type { MemoryStorage } from "@mastra/core/storage";
import type { PinoLogger } from "@mastra/loggers";
import { failureFields } from "../failureDiagnostics.js";
import type { FamilyMemoryRepository } from "./repository.js";
import { resolveSpeakerRole } from "./speakerContext.js";
import type { SpeakerContext } from "./types.js";

type CommittedMessages = Parameters<
	MemoryStorage["saveMessages"]
>[0]["messages"];

function extractMessageText(message: CommittedMessages[number]): string {
	const content = message.content;
	if (!content || typeof content !== "object") return "";
	const partTexts: string[] = [];
	if ("parts" in content && Array.isArray(content.parts)) {
		for (const part of content.parts) {
			if (
				part &&
				typeof part === "object" &&
				"type" in part &&
				part.type === "text" &&
				"text" in part &&
				typeof part.text === "string"
			) {
				partTexts.push(part.text);
			}
		}
	}
	const joinedParts = partTexts.join("").trim();
	if (joinedParts.length > 0) return joinedParts;
	if ("content" in content && typeof content.content === "string") {
		return content.content.trim();
	}
	return "";
}

/**
 * 確定保存された Mastra メッセージ群から、非同期統合対象の `(userText, assistantText)` ペアを抽出する。
 * どちらかが空の場合は統合不要とみなして `undefined` を返す。
 */
export function extractCommittedTurnPair(
	messages: CommittedMessages,
): { userText: string; assistantText: string } | undefined {
	const userSegments: string[] = [];
	const assistantSegments: string[] = [];
	for (const message of messages) {
		const text = extractMessageText(message);
		if (text.length === 0) continue;
		if (message.role === "user") userSegments.push(text);
		else if (message.role === "assistant") assistantSegments.push(text);
	}
	const userText = userSegments.join("\n").trim();
	const assistantText = assistantSegments.join("\n").trim();
	if (userText.length === 0 || assistantText.length === 0) return undefined;
	return { userText, assistantText };
}

/**
 * 家族エージェントの確定コミット後に `family_consolidation_queue` へ追記するコールバックを生成する。
 * `guest` ロールの場合は `undefined` を返し、キュー書き込みを行わない。
 */
export function createConsolidationCommitHook({
	queueStore,
	sessionId,
	speaker,
	logger,
	onEnqueued,
}: {
	queueStore: Pick<FamilyMemoryRepository, "withTransaction">;
	sessionId: string;
	speaker: SpeakerContext;
	logger: PinoLogger;
	onEnqueued?: () => void;
}): ((messages: CommittedMessages) => Promise<void>) | undefined {
	if (speaker.role === "guest") return undefined;
	return async (messages: CommittedMessages): Promise<void> => {
		const pair = extractCommittedTurnPair(messages);
		if (!pair) return;
		const started = performance.now();
		try {
			const queued = await queueStore.withTransaction(async (tx) => {
				// 会話中にゲストへ変更された場合も確定時点のロールを反映する。
				if ((await resolveSpeakerRole(speaker, tx)).role === "guest")
					return false;
				await tx.enqueueConsolidation({
					sessionId,
					userId: speaker.userId,
					userText: pair.userText,
					assistantText: pair.assistantText,
				});
				return true;
			});
			if (!queued) return;
			onEnqueued?.();
			logger.info("Family memory queued", {
				event: "family_memory_queue",
				outcome: "success",
				session_id: sessionId,
				thread_id: `sincromisor:${sessionId}`,
				speaker_id: speaker.userId,
				duration_ms: performance.now() - started,
			});
		} catch (error) {
			// 会話本体は確定済みのため、キュー追記失敗をエラーログへ残したうえで会話完了を維持する。
			logger.error("Family memory queue enqueue failed", {
				event: "family_memory_queue",
				outcome: "failed",
				session_id: sessionId,
				thread_id: `sincromisor:${sessionId}`,
				speaker_id: speaker.userId,
				...failureFields(error),
				duration_ms: performance.now() - started,
			});
		}
	};
}
