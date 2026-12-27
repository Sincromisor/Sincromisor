import type { CharacterBehaviorAiSpeechSnapshot } from "./characterBehaviorTypes";

type ApplySpeechCancelledOptions = {
    speechId: number;
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot;
    nowMs: number;
};

/**
 * 発話取消通知を受け、対象発話のAI発話状態と保持期限を即時終了する。
 * `lastUpdatedAtMs` もクリアすることで、`aiSpeechHoldMs` による口形残留や復活を防ぐ。
 */
export function applySpeechCancelledToAiSpeech(
    options: ApplySpeechCancelledOptions,
): CharacterBehaviorAiSpeechSnapshot {
    const { speechId, currentAiSpeech, nowMs } = options;
    if (currentAiSpeech.speechId !== speechId) {
        return currentAiSpeech;
    }
    if (!currentAiSpeech.isSpeaking && currentAiSpeech.lastUpdatedAtMs === undefined) {
        return currentAiSpeech;
    }
    return {
        ...currentAiSpeech,
        isSpeaking: false,
        currentVowel: undefined,
        currentText: undefined,
        currentLengthSeconds: 0,
        currentMoraId: undefined,
        currentMoraDeadlineMs: undefined,
        beatKind: undefined,
        beatText: undefined,
        beatIntensity: 0,
        lastUpdatedAtMs: undefined,
        lastEndedAtMs: nowMs,
    };
}
