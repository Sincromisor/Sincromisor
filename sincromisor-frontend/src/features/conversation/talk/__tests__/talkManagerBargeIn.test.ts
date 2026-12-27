import { describe, expect, it } from "vitest";
import {
    applyTelopChannelMessageToAiSpeech,
    refreshAiSpeechFromCurrentMora,
} from "../../../../character/behavior/characterBehaviorAiSpeech";
import { applySpeechCancelledToAiSpeech } from "../../../../character/behavior/characterBehaviorAiSpeechCancel";
import { createDefaultBehaviorAiSpeechSnapshot } from "../../../../character/behavior/characterBehaviorSnapshots";
import { ChatMessageService } from "../../chat/model/chatMessageService";
import { TalkManager } from "../talkManager";

describe("Barge-in 発話取消時のフロントエンド整合性", () => {
    it("cancelSpeech で現在モーラとAI発話保持期限を即時終了し、遅着telopとsystem更新による復活を遮断する", () => {
        const talk = TalkManager.getManager();
        const chat = ChatMessageService.getService();
        talk.beginSession();

        // 発話1のチャット応答とテロップを受信して発話中にする。
        talk.addTextChannelMessage(
            {
                message_id: "sys-1",
                message_type: "system",
                speaker_id: "ai",
                speaker_name: "AI",
                speech_id: 1,
                message: "こんにちは、今日は",
                created_at: 1000,
            },
            "chat",
        );
        talk.addTelopChannelMessage({
            speech_id: 1,
            timestamp: 0,
            message: "こんにちは、今日は",
            vowel: "o",
            text: "こ",
            length: 0.4,
            new_text: true,
        });
        const activeMora = talk.currentMora();
        expect(activeMora?.mora.speech_id).toBe(1);
        if (!activeMora) {
            throw new Error("activeMora must be defined");
        }
        const telopBeforeCancel = talk.getTelopTextSegmentsSnapshot();

        const expressions = new Map<number, number>();
        const speaking = applyTelopChannelMessageToAiSpeech({
            message: activeMora.mora,
            currentMora: activeMora,
            currentAiSpeech: createDefaultBehaviorAiSpeechSnapshot(),
            expressionCodeBySpeechId: expressions,
            nowMs: 1000,
        });
        expect(speaking.isSpeaking).toBe(true);

        // Barge-in 取消通知を受信すると即座にモーラが消え、aiSpeechHoldMs を待たず閉口状態になる。
        talk.cancelSpeech(1, "barge_in");
        expect(talk.currentMora()).toBeUndefined();

        const stopped = applySpeechCancelledToAiSpeech({
            speechId: 1,
            currentAiSpeech: speaking,
            nowMs: 1050,
        });
        expect(stopped.isSpeaking).toBe(false);
        expect(stopped.currentVowel).toBeUndefined();
        expect(stopped.lastUpdatedAtMs).toBeUndefined();

        // 直後の描画フレームでも aiSpeechHoldMs で発話状態が復活しない。
        const refreshed = refreshAiSpeechFromCurrentMora({
            currentMora: talk.currentMora(),
            currentAiSpeech: stopped,
            expressionCodeBySpeechId: expressions,
            nowMs: 1066,
        });
        expect(refreshed.isSpeaking).toBe(false);

        // ネットワーク遅延で旧発話1の telop_ch や system 応答が遅着しても無視される。
        talk.addTelopChannelMessage({
            speech_id: 1,
            timestamp: 0.2,
            message: "こんにちは、今日は",
            vowel: "a",
            text: "は",
            length: 0.2,
            new_text: true,
        });
        talk.addTextChannelMessage(
            {
                message_id: "sys-1",
                message_type: "system",
                speaker_id: "ai",
                speaker_name: "AI",
                speech_id: 1,
                message: "こんにちは、今日はいい天気ですね",
                created_at: 1001,
            },
            "chat",
        );
        expect(talk.currentMora()).toBeUndefined();
        expect(talk.getTelopTextSegmentsSnapshot()).toEqual(telopBeforeCancel);
        expect(
            chat.getSnapshot().messages.find((record) => record.message.message_id === "sys-1")
                ?.message.message,
        ).toBe("こんにちは、今日は");

        // 新規発話2のユーザー発話と後続応答テロップは正常に再開できる。
        talk.addTextChannelMessage(
            {
                message_id: "usr-2",
                message_type: "user",
                speaker_id: "user",
                speaker_name: "User",
                speech_id: 2,
                message: "別の質問です",
                created_at: 1002,
            },
            "chat",
        );
        talk.addTelopChannelMessage({
            speech_id: 2,
            timestamp: 0,
            message: "はい、どうぞ",
            vowel: "a",
            text: "は",
            length: 0.2,
            new_text: true,
        });
        expect(talk.currentMora()?.mora.speech_id).toBe(2);
    });
});
