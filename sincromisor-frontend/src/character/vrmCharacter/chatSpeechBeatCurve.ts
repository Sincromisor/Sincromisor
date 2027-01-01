/**
 * `chat` モードの AI 発話ビートに使う非対称波形と決定論的バリエーション計算。
 *
 * 開始直後の小さな予備動作、素早い頂点到達、緩やかな余韻減衰を一つの正規化カーブで表し、
 * ビート種別に応じた強度・持続時間の倍率と決定論的ハッシュを `ChatSpeechMotionState` へ提供する。
 */
import type { CharacterBehaviorAiSpeechBeatKind } from "../behavior/characterBehaviorTypes";
import { CHARACTER_IDLE_MOTION_CONFIG } from "./characterMotionConfig";

const SUPPORT_WEIGHT_MIN = 0.28;
const SUPPORT_WEIGHT_SPAN = 0.24;

/**
 * 発話ビートの正規化進行度（`0..1`）から非対称な強度を返す。
 *
 * 開始直後に負の予備動作（わずかな逆引き）を挟み、素早く頂点 `1.0` に到達した後、
 * 緩やかな余韻を持って `0` へ戻る。区間外および非有限値は `0`。
 */
export function evaluateSpeechBeatEnvelope(phase: number): number {
    if (!Number.isFinite(phase) || phase <= 0 || phase >= 1) {
        return 0;
    }
    const arms = CHARACTER_IDLE_MOTION_CONFIG.arms;
    const anticipationEnd = arms.speechAnticipationEndPhase;
    const peakPhase = arms.speechPeakPhase;

    if (phase < anticipationEnd) {
        const u = phase / anticipationEnd;
        return -arms.speechAnticipationDepth * Math.sin(Math.PI * u);
    }
    if (phase < peakPhase) {
        const u = (phase - anticipationEnd) / (peakPhase - anticipationEnd);
        return Math.sin((Math.PI / 2) * u) ** 2;
    }
    const u = (phase - peakPhase) / (1 - peakPhase);
    return (0.5 * (1 + Math.cos(Math.PI * u))) ** 1.7;
}

/** ビート種別に応じたジェスチャー強度の倍率を返す。 */
export function getBeatKindScale(beatKind: CharacterBehaviorAiSpeechBeatKind | undefined): number {
    if (beatKind === "speech_start") {
        return 1;
    }
    if (beatKind === "punctuation") {
        return 0.45;
    }
    return 0.72;
}

/** ビート種別に応じた持続時間の倍率を返す。 */
export function getBeatDurationScale(
    beatKind: CharacterBehaviorAiSpeechBeatKind | undefined,
): number {
    if (beatKind === "speech_start") {
        return 1.08;
    }
    if (beatKind === "punctuation") {
        return 0.8;
    }
    return 1.0;
}

/** 非利き側の腕の追従係数をビートIDから決定論的に算出する（`0.28..0.52`）。 */
export function resolveSupportWeight(beatId: number): number {
    const normalized = (mixBeatHash(beatId, 53) >>> 0) / 0xffffffff;
    return SUPPORT_WEIGHT_MIN + normalized * SUPPORT_WEIGHT_SPAN;
}

/** ビートIDと用途ソルトから決定論的な 32bit ハッシュ値を生成する。 */
export function mixBeatHash(beatId: number, salt: number): number {
    let hash = Math.imul(Math.trunc(beatId) ^ salt, 0x27d4eb2d);
    hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
    hash ^= hash >>> 13;
    return hash;
}
