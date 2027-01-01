import {
    ANIMATED_EMOTION_PRESETS,
    type AnimatedEmotionPreset,
    CHAT_BASE_RELAXED_WEIGHT,
    CHAT_BASE_SUPPRESS_THRESHOLD,
    EMOTION_OVERSHOOT_PEAK_PROGRESS,
    EMOTION_RELEASE_EASE_POWER,
    type EmotionEnvelopeSpec,
} from "./faceEmotionValues";

/** 各感情プリセットが保持する独立トラックの進行状態。 */
export type EmotionTrackState =
    | { readonly mode: "idle"; readonly value: 0 }
    | {
          readonly mode: "active";
          readonly value: number;
          readonly startValue: number;
          readonly spec: EmotionEnvelopeSpec;
          readonly startMs: number;
      }
    | {
          readonly mode: "releasing";
          readonly value: number;
          readonly startValue: number;
          readonly startMs: number;
          readonly releaseMs: number;
      };

/** 全アニメーション対象プリセットの独立トラック集合。 */
export type EmotionTrackMap = Record<AnimatedEmotionPreset, EmotionTrackState>;

/** VRMExpressionManager へ適用する各プリセットの最終重み（0〜1）。 */
export type EmotionPresetWeights = Record<AnimatedEmotionPreset, number>;

const IDLE_TRACK: EmotionTrackState = { mode: "idle", value: 0 };

function clampUnitWeight(value: number): number {
    if (!Number.isFinite(value) || value <= 0) {
        return 0;
    }
    return Math.min(value, 1);
}

/** すべての感情トラックを停止状態（重み 0）で生成する。 */
export function createIdleEmotionTracks(): EmotionTrackMap {
    return {
        relaxed: IDLE_TRACK,
        happy: IDLE_TRACK,
        sad: IDLE_TRACK,
        angry: IDLE_TRACK,
        surprised: IDLE_TRACK,
    };
}

/**
 * 立ち上がり区間（進行度 0〜1）の重みを計算する。
 *
 * `startValue` から始めることで、減衰中の同じ感情が再トリガーされても 0 への瞬断を起こさない。
 * `overshootMultiplier > 1` のときは頂点でわずかに目標値を超えてからホールド値へ滑らかに戻る。
 */
export function evaluateEmotionAttackValue(params: {
    startValue: number;
    targetIntensity: number;
    progress: number;
    overshootMultiplier: number;
}): number {
    const startValue = clampUnitWeight(params.startValue);
    const targetIntensity = clampUnitWeight(params.targetIntensity);
    if (params.progress <= 0) {
        return startValue;
    }
    if (params.progress >= 1) {
        return targetIntensity;
    }
    if (params.overshootMultiplier <= 1) {
        const eased = Math.sin(params.progress * Math.PI * 0.5);
        return clampUnitWeight(startValue + (targetIntensity - startValue) * eased);
    }

    const peakValue = clampUnitWeight(targetIntensity * params.overshootMultiplier);
    const peakProgress = EMOTION_OVERSHOOT_PEAK_PROGRESS;
    if (params.progress <= peakProgress) {
        const rise = Math.sin((params.progress / peakProgress) * Math.PI * 0.5);
        return clampUnitWeight(startValue + (peakValue - startValue) * rise);
    }

    const settleProgress = (params.progress - peakProgress) / (1 - peakProgress);
    // 頂点とホールド端の両方で傾きを 0 に揃え、戻り際の折れ目をなくす。
    const settle = 0.5 - 0.5 * Math.cos(settleProgress * Math.PI);
    return clampUnitWeight(peakValue + (targetIntensity - peakValue) * settle);
}

/** リリース区間（進行度 0〜1）の重みを ease-out で減衰させて返す。 */
export function evaluateEmotionReleaseValue(startValue: number, progress: number): number {
    const clampedStart = clampUnitWeight(startValue);
    if (clampedStart === 0 || progress >= 1) {
        return 0;
    }
    if (progress <= 0) {
        return clampedStart;
    }
    return clampUnitWeight(clampedStart * (1 - progress) ** EMOTION_RELEASE_EASE_POWER);
}

function advanceSingleTrack(track: EmotionTrackState, nowMs: number): EmotionTrackState {
    if (track.mode === "idle") {
        return IDLE_TRACK;
    }
    if (track.mode === "releasing") {
        const releaseMs = Math.max(track.releaseMs, 1);
        const progress = (nowMs - track.startMs) / releaseMs;
        const value = evaluateEmotionReleaseValue(track.startValue, progress);
        return value > 0 ? { ...track, value } : IDLE_TRACK;
    }

    const attackMs = Math.max(track.spec.attackMs, 1);
    const holdEndMs = track.startMs + attackMs + Math.max(track.spec.holdMs, 0);
    const releaseMs = Math.max(track.spec.releaseMs, 1);
    const elapsedMs = nowMs - track.startMs;

    if (elapsedMs < attackMs) {
        const value = evaluateEmotionAttackValue({
            startValue: track.startValue,
            targetIntensity: track.spec.intensity,
            progress: elapsedMs / attackMs,
            overshootMultiplier: track.spec.overshootMultiplier,
        });
        return { ...track, value };
    }
    if (nowMs < holdEndMs) {
        return { ...track, value: clampUnitWeight(track.spec.intensity) };
    }
    const value = evaluateEmotionReleaseValue(
        track.spec.intensity,
        (nowMs - holdEndMs) / releaseMs,
    );
    return value > 0 ? { ...track, value } : IDLE_TRACK;
}

/** 全トラックを指定時刻 `nowMs` まで進め、完了したトラックを `idle` に戻す。 */
export function advanceEmotionTracks(tracks: EmotionTrackMap, nowMs: number): EmotionTrackMap {
    return {
        relaxed: advanceSingleTrack(tracks.relaxed, nowMs),
        happy: advanceSingleTrack(tracks.happy, nowMs),
        sad: advanceSingleTrack(tracks.sad, nowMs),
        angry: advanceSingleTrack(tracks.angry, nowMs),
        surprised: advanceSingleTrack(tracks.surprised, nowMs),
    };
}

function moveTrackToReleasing(track: EmotionTrackState, nowMs: number): EmotionTrackState {
    if (track.mode !== "active") {
        return track;
    }
    if (track.value <= 0) {
        return IDLE_TRACK;
    }
    const holdEndMs =
        track.startMs + Math.max(track.spec.attackMs, 1) + Math.max(track.spec.holdMs, 0);
    const endMs = holdEndMs + Math.max(track.spec.releaseMs, 1);
    // すでに自然なリリースへ入っている場合は残り時間だけ引き継ぎ、減衰を不自然に引き延ばさない。
    const releaseMs =
        nowMs >= holdEndMs ? Math.max(endMs - nowMs, 1) : Math.max(track.spec.releaseMs, 1);
    return {
        mode: "releasing",
        value: track.value,
        startValue: track.value,
        startMs: nowMs,
        releaseMs,
    };
}

/**
 * 新しい感情をトリガーし、他のアクティブな感情をリリーストラックへ移してクロスフェードを開始する。
 * `spec` が `undefined`（`neutral`）のときはアクティブ感情をすべて滑らかに減衰させる。
 */
export function triggerEmotionTrack(
    tracks: EmotionTrackMap,
    spec: EmotionEnvelopeSpec | undefined,
    nowMs: number,
): EmotionTrackMap {
    const evaluated = advanceEmotionTracks(tracks, nowMs);
    const next: EmotionTrackMap = {
        relaxed: moveTrackToReleasing(evaluated.relaxed, nowMs),
        happy: moveTrackToReleasing(evaluated.happy, nowMs),
        sad: moveTrackToReleasing(evaluated.sad, nowMs),
        angry: moveTrackToReleasing(evaluated.angry, nowMs),
        surprised: moveTrackToReleasing(evaluated.surprised, nowMs),
    };
    if (!spec) {
        return next;
    }
    const current = evaluated[spec.preset];
    next[spec.preset] = {
        mode: "active",
        value: current.value,
        startValue: current.value,
        spec,
        startMs: nowMs,
    };
    return next;
}

function normalizeWeightsTotal(weights: EmotionPresetWeights): EmotionPresetWeights {
    const total = weights.relaxed + weights.happy + weights.sad + weights.angry + weights.surprised;
    if (total <= 1) {
        return weights;
    }
    const scale = 1 / total;
    let maxPreset: AnimatedEmotionPreset = "relaxed";
    for (const preset of ANIMATED_EMOTION_PRESETS) {
        weights[preset] = clampUnitWeight(weights[preset] * scale);
        if (weights[preset] > weights[maxPreset]) {
            maxPreset = preset;
        }
    }
    const scaledTotal =
        weights.relaxed + weights.happy + weights.sad + weights.angry + weights.surprised;
    if (scaledTotal > 1) {
        // 浮動小数点誤差で総和がわずかに 1 を超えた分を最大成分から吸収する。
        weights[maxPreset] = Math.max(0, weights[maxPreset] - (scaledTotal - 1));
    }
    return weights;
}

/**
 * 各トラックの現在値と `chat` モード待機時のベース表情を合成し、安全な重み（個別・総和ともに `[0, 1]`）を返す。
 */
export function computeBlendedEmotionWeights(params: {
    tracks: EmotionTrackMap;
    applyChatBase: boolean;
}): EmotionPresetWeights {
    const weights: EmotionPresetWeights = {
        relaxed: clampUnitWeight(params.tracks.relaxed.value),
        happy: clampUnitWeight(params.tracks.happy.value),
        sad: clampUnitWeight(params.tracks.sad.value),
        angry: clampUnitWeight(params.tracks.angry.value),
        surprised: clampUnitWeight(params.tracks.surprised.value),
    };
    if (params.applyChatBase) {
        const otherPeak = Math.max(weights.happy, weights.sad, weights.angry, weights.surprised);
        const suppression = clampUnitWeight(1 - otherPeak / CHAT_BASE_SUPPRESS_THRESHOLD);
        weights.relaxed = Math.max(weights.relaxed, CHAT_BASE_RELAXED_WEIGHT * suppression);
    }
    return normalizeWeightsTotal(weights);
}
