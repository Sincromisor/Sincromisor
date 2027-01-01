import { MathUtils } from "three";
import type { CharacterInteractionState } from "./characterBehaviorState";
import { BLINK_INTERVAL_BY_STATE, EYE_BEHAVIOR_CONFIG } from "./eyeBehaviorValues";

/** 既定の 60fps 相当フレーム間隔（ms）。低頻度描画判定の初期値として用いる。 */
export const DEFAULT_BLINK_FRAME_INTERVAL_MS = 1000 / 60;

/** 乱数関数から安全に [epsilon, 1 - epsilon] 範囲の値を取り出し、対数計算の破綻を防ぐ。 */
function clampUnitRandom(random: () => number): number {
    const value = random();
    if (!Number.isFinite(value)) {
        return 0.5;
    }
    return MathUtils.clamp(value, 1e-6, 1 - 1e-6);
}

/**
 * 状態別の平均まばたき間隔を指数分布でサンプリングし、最小・最大の範囲へ制限する。
 *
 * 一様分布では出ない短い連発や自然な長い間を再現しつつ、極端な連続・停止はクランプで抑える。
 */
export function sampleBlinkIntervalMs(
    state: CharacterInteractionState,
    random: () => number = Math.random,
): number {
    const config = BLINK_INTERVAL_BY_STATE[state];
    const u = clampUnitRandom(random);
    const sampled = -Math.log(1 - u) * config.meanMs;
    return MathUtils.clamp(sampled, config.minMs, config.maxMs);
}

/** ダブルブリンクの 1 回目と 2 回目の間に挟む開眼間隔（ms）を返す。 */
export function sampleDoubleBlinkGapMs(random: () => number = Math.random): number {
    const minMs = EYE_BEHAVIOR_CONFIG.doubleBlinkGapMinMs;
    const maxMs = EYE_BEHAVIOR_CONFIG.doubleBlinkGapMaxMs;
    const value = random();
    const u = Number.isFinite(value) ? MathUtils.clamp(value, 0, 1) : 0.5;
    return minMs + (maxMs - minMs) * u;
}

/**
 * まばたき進行度（0〜1）から閉じ具合（0: 開眼, 1: 閉眼）を返す非対称イージング曲線。
 *
 * 速く閉じ、わずかな閉眼保持を挟み、緩やかに減速しながら開くことで機械的な三角波を避ける。
 */
export function evaluateBlinkWeight(progress: number): number {
    if (progress <= 0 || progress >= 1) {
        return 0;
    }
    const closeEnd = EYE_BEHAVIOR_CONFIG.blinkCloseRatio;
    const holdEnd = closeEnd + EYE_BEHAVIOR_CONFIG.blinkHoldRatio;
    if (progress < closeEnd) {
        const u = progress / closeEnd;
        return Math.sin(u * Math.PI * 0.5);
    }
    if (progress < holdEnd) {
        return 1;
    }
    const openDuration = Math.max(1 - holdEnd, 1e-6);
    const u = MathUtils.clamp((progress - holdEnd) / openDuration, 0, 1);
    return (1 - u) ** EYE_BEHAVIOR_CONFIG.blinkOpenEasePower;
}

/**
 * 観測されたフレーム間隔に応じてまばたき持続時間（ms）を調整する。
 *
 * 60fps/30fps では規定時間を保ち、15fps 静止待機のようにフレーム間隔が長い環境だけ
 * 持続時間を少し伸ばして 2 フレームで飛び過ぎないようにする。
 */
export function resolveBlinkDurationMs(observedFrameIntervalMs: number): number {
    const baseMs = EYE_BEHAVIOR_CONFIG.blinkDurationMs;
    if (observedFrameIntervalMs < EYE_BEHAVIOR_CONFIG.lowFpsFrameIntervalThresholdMs) {
        return baseMs;
    }
    const stretched = observedFrameIntervalMs * EYE_BEHAVIOR_CONFIG.lowFpsBlinkFrameTarget;
    return MathUtils.clamp(stretched, baseMs, EYE_BEHAVIOR_CONFIG.lowFpsBlinkMaxDurationMs);
}
