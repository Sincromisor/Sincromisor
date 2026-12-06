import { describe, expect, it } from "vitest";
import type { CurrentMora } from "../../../features/conversation/talk/talkManager";
import type { TelopChannelMessage } from "../../../features/rtc/rtcMessage";
import {
    applyTelopChannelMessageToAiSpeech,
    refreshAiSpeechFromCurrentMora,
} from "../characterBehaviorAiSpeech";
import { createDefaultBehaviorAiSpeechSnapshot } from "../characterBehaviorSnapshots";

function telop(overrides: Partial<TelopChannelMessage>): TelopChannelMessage {
    return {
        speech_id: 1,
        timestamp: 0,
        message: "テスト",
        text: "あ",
        vowel: "a",
        length: 0.15,
        new_text: true,
        ...overrides,
    };
}

describe("characterBehaviorAiSpeech", () => {
    it("2回目以降の発話でもTalkManagerのmoraIDと期限をそのまま引き継ぐ", () => {
        const expressions = new Map<number, number>();
        const message = telop({ speech_id: 2, text: "お", vowel: "o", length: 0.2 });
        const currentMora: CurrentMora = {
            moraID: 28,
            mora: message,
            msec: 200,
            endTime: 5200,
        };

        const applied = applyTelopChannelMessageToAiSpeech({
            message,
            currentMora,
            currentAiSpeech: createDefaultBehaviorAiSpeechSnapshot(),
            expressionCodeBySpeechId: expressions,
            nowMs: 5000,
        });
        const refreshed = refreshAiSpeechFromCurrentMora({
            currentMora,
            currentAiSpeech: applied,
            expressionCodeBySpeechId: expressions,
            nowMs: 5016,
        });

        expect(applied.currentMoraId).toBe(28);
        expect(applied.currentMoraDeadlineMs).toBe(5200);
        expect(refreshed.currentMoraId).toBe(28);
        expect(refreshed.currentVowel).toBe("o");
    });

    it("現在のモーラと食い違うnew_text=falseで母音を書き換えず往復振動を防ぐ", () => {
        const expressions = new Map<number, number>();
        const activeMessage = telop({ speech_id: 1, timestamp: 0.2, text: "あ", vowel: "a" });
        const currentMora: CurrentMora = {
            moraID: 5,
            mora: activeMessage,
            msec: 150,
            endTime: 350,
        };

        const active = applyTelopChannelMessageToAiSpeech({
            message: activeMessage,
            currentMora,
            currentAiSpeech: createDefaultBehaviorAiSpeechSnapshot(),
            expressionCodeBySpeechId: expressions,
            nowMs: 200,
        });

        // 先頭欠損や遅延で別モーラの new_text=false が届いても現在の母音を上書きしない。
        const mismatched = applyTelopChannelMessageToAiSpeech({
            message: telop({
                speech_id: 1,
                timestamp: 0.24,
                text: "い",
                vowel: "i",
                new_text: false,
            }),
            currentMora,
            currentAiSpeech: active,
            expressionCodeBySpeechId: expressions,
            nowMs: 240,
        });

        expect(mismatched).toBe(active);
        expect(mismatched.currentVowel).toBe("a");
    });

    it("期限内の休止モーラでは直前の母音を引きずらない", () => {
        const expressions = new Map<number, number>();
        const vowelMessage = telop({ text: "あ", vowel: "a" });
        const speaking = applyTelopChannelMessageToAiSpeech({
            message: vowelMessage,
            currentMora: { moraID: 1, mora: vowelMessage, msec: 150, endTime: 150 },
            currentAiSpeech: createDefaultBehaviorAiSpeechSnapshot(),
            expressionCodeBySpeechId: expressions,
            nowMs: 0,
        });

        const pauseMessage = telop({ text: "", vowel: "", length: 0.1, timestamp: 0.15 });
        const refreshed = refreshAiSpeechFromCurrentMora({
            currentMora: { moraID: 2, mora: pauseMessage, msec: 100, endTime: 250 },
            currentAiSpeech: speaking,
            expressionCodeBySpeechId: expressions,
            nowMs: 160,
        });

        expect(refreshed.isSpeaking).toBe(true);
        expect(refreshed.currentMoraId).toBe(2);
        expect(refreshed.currentVowel).toBeUndefined();
        expect(refreshed.currentText).toBeUndefined();
    });
});
