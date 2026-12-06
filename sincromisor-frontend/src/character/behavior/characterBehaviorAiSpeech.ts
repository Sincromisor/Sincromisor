import type { CurrentMora } from "../../features/conversation/talk/talkManager";
import type { ChatMessage, TelopChannelMessage } from "../../features/rtc/rtcMessage";
import {
    BEHAVIOR_TIMING,
    type CharacterBehaviorAiSpeechBeatKind,
    type CharacterBehaviorAiSpeechSnapshot,
} from "./characterBehaviorTypes";
import { nonEmptyStringOrUndefined, nonNegativeNumberOrZero } from "./characterBehaviorValues";

type AiSpeechBeat = {
    kind: CharacterBehaviorAiSpeechBeatKind;
    text?: string;
    intensity: number;
};

type ApplyTextChannelMessageOptions = {
    message: ChatMessage;
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot;
    expressionCodeBySpeechId: Map<number, number>;
    nowMs: number;
};

type ApplyTelopChannelMessageOptions = {
    message: TelopChannelMessage;
    currentMora?: CurrentMora;
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot;
    expressionCodeBySpeechId: Map<number, number>;
    nowMs: number;
};

type RefreshAiSpeechFromCurrentMoraOptions = {
    currentMora: CurrentMora | undefined;
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot;
    expressionCodeBySpeechId: Map<number, number>;
    nowMs: number;
};

export function applyTextChannelMessageToAiSpeech(
    options: ApplyTextChannelMessageOptions,
): CharacterBehaviorAiSpeechSnapshot {
    if (options.message.message_type !== "system") {
        return options.currentAiSpeech;
    }
    const expressionCode =
        typeof options.message.expression_code === "number"
            ? options.message.expression_code
            : undefined;
    if (expressionCode === undefined) {
        options.expressionCodeBySpeechId.delete(options.message.speech_id);
    } else {
        options.expressionCodeBySpeechId.set(options.message.speech_id, expressionCode);
    }
    const shouldApplyToCurrentSpeech =
        options.currentAiSpeech.speechId === undefined ||
        options.currentAiSpeech.speechId === options.message.speech_id ||
        !options.currentAiSpeech.isSpeaking;
    return {
        ...options.currentAiSpeech,
        speechId: shouldApplyToCurrentSpeech
            ? options.message.speech_id
            : options.currentAiSpeech.speechId,
        expressionCode: shouldApplyToCurrentSpeech
            ? expressionCode
            : options.currentAiSpeech.expressionCode,
        lastTextMessage: options.message,
        // テキストの到着だけでは再生開始・継続と判定しない。
    };
}

/**
 * `telop_ch` の受信イベントを AI 発話状態へ反映する。
 *
 * `new_text: false` の継続通知が現在のモーラと食い違う場合（先頭パケット欠損や順不同受信）は、
 * 描画フレーム側の `TalkManager.currentMora()` と母音が往復振動しないよう状態を上書きしない。
 */
export function applyTelopChannelMessageToAiSpeech(
    options: ApplyTelopChannelMessageOptions,
): CharacterBehaviorAiSpeechSnapshot {
    if (!options.message.new_text && !matchesActiveMora(options)) {
        return options.currentAiSpeech;
    }
    const { message, currentMora, currentAiSpeech, expressionCodeBySpeechId, nowMs } = options;
    const speechChanged = currentAiSpeech.speechId !== message.speech_id;
    const wasSpeaking = currentAiSpeech.isSpeaking && !speechChanged;
    const beat = nextAiSpeechBeat({ message, currentAiSpeech, nowMs });
    return {
        ...currentAiSpeech,
        isSpeaking: true,
        speechId: message.speech_id,
        currentMoraId: resolveTelopMoraId(message.new_text, currentMora, currentAiSpeech),
        currentMoraDeadlineMs: currentMora?.endTime ?? currentAiSpeech.currentMoraDeadlineMs,
        expressionCode: speechChanged
            ? expressionCodeForSpeech(expressionCodeBySpeechId, message.speech_id)
            : currentAiSpeech.expressionCode,
        currentVowel: nonEmptyStringOrUndefined(message.vowel),
        currentText: nonEmptyStringOrUndefined(message.text),
        currentLengthSeconds: nonNegativeNumberOrZero(message.length),
        ...resolveBeatFields(beat, speechChanged, currentAiSpeech, nowMs),
        lastTelopMessage: message,
        lastStartedAtMs: wasSpeaking ? currentAiSpeech.lastStartedAtMs : nowMs,
        lastUpdatedAtMs: nowMs,
        lastEndedAtMs: undefined,
    };
}

/**
 * 描画フレームごとに `TalkManager.currentMora()` と保持期限から AI 発話状態を更新する。
 *
 * 期限内のモーラが存在するときは無音・休止（空文字の母音）でも直前の母音へフォールバックせず、
 * 現在のモーラ内容をそのまま反映する。
 */
export function refreshAiSpeechFromCurrentMora(
    options: RefreshAiSpeechFromCurrentMoraOptions,
): CharacterBehaviorAiSpeechSnapshot {
    const { currentMora, currentAiSpeech, expressionCodeBySpeechId, nowMs } = options;
    const heldByRecentTelop =
        currentAiSpeech.lastUpdatedAtMs !== undefined &&
        nowMs - currentAiSpeech.lastUpdatedAtMs <= BEHAVIOR_TIMING.aiSpeechHoldMs;
    if (currentMora !== undefined) {
        return buildSpeakingSnapshotFromMora(
            currentMora,
            currentAiSpeech,
            expressionCodeBySpeechId,
            nowMs,
        );
    }
    if (heldByRecentTelop) {
        return buildHeldSpeakingSnapshot(currentAiSpeech, expressionCodeBySpeechId);
    }
    if (!currentAiSpeech.isSpeaking) {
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
        lastEndedAtMs: nowMs,
    };
}

function resolveTelopMoraId(
    isNewText: boolean,
    currentMora: CurrentMora | undefined,
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot,
): number | undefined {
    if (currentMora !== undefined) {
        return currentMora.moraID;
    }
    return isNewText ? (currentAiSpeech.currentMoraId ?? -1) + 1 : currentAiSpeech.currentMoraId;
}

function resolveBeatFields(
    beat: AiSpeechBeat | undefined,
    speechChanged: boolean,
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot,
    nowMs: number,
): Pick<
    CharacterBehaviorAiSpeechSnapshot,
    "beatId" | "beatKind" | "beatText" | "beatIntensity" | "lastBeatAtMs"
> {
    if (beat !== undefined) {
        return {
            beatId: currentAiSpeech.beatId + 1,
            beatKind: beat.kind,
            beatText: beat.text,
            beatIntensity: beat.intensity,
            lastBeatAtMs: nowMs,
        };
    }
    if (speechChanged) {
        return {
            beatId: currentAiSpeech.beatId,
            beatKind: undefined,
            beatText: undefined,
            beatIntensity: 0,
            lastBeatAtMs: currentAiSpeech.lastBeatAtMs,
        };
    }
    return {
        beatId: currentAiSpeech.beatId,
        beatKind: currentAiSpeech.beatKind,
        beatText: currentAiSpeech.beatText,
        beatIntensity: currentAiSpeech.beatIntensity,
        lastBeatAtMs: currentAiSpeech.lastBeatAtMs,
    };
}

function buildSpeakingSnapshotFromMora(
    currentMora: CurrentMora,
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot,
    expressionCodeBySpeechId: Map<number, number>,
    nowMs: number,
): CharacterBehaviorAiSpeechSnapshot {
    const speechId = currentMora.mora.speech_id;
    return {
        ...currentAiSpeech,
        isSpeaking: true,
        speechId,
        currentMoraId: currentMora.moraID,
        currentMoraDeadlineMs: currentMora.endTime,
        expressionCode: expressionCodeForSpeech(expressionCodeBySpeechId, speechId),
        currentVowel: nonEmptyStringOrUndefined(currentMora.mora.vowel),
        currentText: nonEmptyStringOrUndefined(currentMora.mora.text),
        currentLengthSeconds: nonNegativeNumberOrZero(currentMora.mora.length),
        lastUpdatedAtMs: nowMs,
        lastEndedAtMs: undefined,
    };
}

function buildHeldSpeakingSnapshot(
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot,
    expressionCodeBySpeechId: Map<number, number>,
): CharacterBehaviorAiSpeechSnapshot {
    const speechId = currentAiSpeech.speechId;
    return {
        ...currentAiSpeech,
        isSpeaking: true,
        expressionCode:
            speechId === undefined
                ? currentAiSpeech.expressionCode
                : expressionCodeForSpeech(expressionCodeBySpeechId, speechId),
        lastEndedAtMs: undefined,
    };
}

function matchesActiveMora(options: ApplyTelopChannelMessageOptions): boolean {
    const { message, currentMora, currentAiSpeech } = options;
    if (currentMora !== undefined) {
        return (
            currentMora.mora.speech_id === message.speech_id &&
            currentMora.mora.text === message.text &&
            currentMora.mora.vowel === message.vowel
        );
    }
    return (
        currentAiSpeech.isSpeaking &&
        currentAiSpeech.speechId === message.speech_id &&
        currentAiSpeech.currentText === nonEmptyStringOrUndefined(message.text) &&
        currentAiSpeech.currentVowel === nonEmptyStringOrUndefined(message.vowel)
    );
}

function nextAiSpeechBeat(options: {
    message: TelopChannelMessage;
    currentAiSpeech: CharacterBehaviorAiSpeechSnapshot;
    nowMs: number;
}): AiSpeechBeat | undefined {
    if (!options.message.new_text) {
        return undefined;
    }

    const speechChanged =
        !options.currentAiSpeech.isSpeaking ||
        options.currentAiSpeech.speechId !== options.message.speech_id;
    const text =
        nonEmptyStringOrUndefined(options.message.text) ??
        nonEmptyStringOrUndefined(options.message.message);
    const lengthSeconds = nonNegativeNumberOrZero(options.message.length);
    const isPunctuation = /[、。,.!?！？]/.test(options.message.text);
    const isPhrasePause = lengthSeconds >= BEHAVIOR_TIMING.aiSpeechPhrasePauseSeconds;
    const lastBeatAtMs = options.currentAiSpeech.lastBeatAtMs;
    const enoughCadenceGap =
        lastBeatAtMs === undefined ||
        options.nowMs - lastBeatAtMs >= BEHAVIOR_TIMING.aiSpeechCadenceBeatMs;

    if (speechChanged) {
        return { kind: "speech_start", text, intensity: 0.8 };
    }
    if (isPunctuation) {
        return { kind: "punctuation", text, intensity: 0.55 };
    }
    if (isPhrasePause && enoughCadenceGap) {
        return { kind: "phrase", text, intensity: 0.62 };
    }
    if (enoughCadenceGap) {
        return { kind: "cadence", text, intensity: 0.42 };
    }
    return undefined;
}

function expressionCodeForSpeech(
    expressionCodeBySpeechId: Map<number, number>,
    speechId: number,
): number | undefined {
    return expressionCodeBySpeechId.get(speechId);
}
