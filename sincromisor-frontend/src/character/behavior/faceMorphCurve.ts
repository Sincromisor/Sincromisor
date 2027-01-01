import { MathUtils } from "three";

/** 臨界減衰スプリングの1プリセット分の状態（重み 0〜1 と速度 1/ms）。 */
export type CriticalSpringState = {
    weight: number;
    velocity: number;
};

/** 臨界減衰スプリングの開閉時定数（ミリ秒）。開く側を短くすると発話の立ち上がりが明瞭になる。 */
export type CriticalSpringTiming = {
    openSmoothTimeMs: number;
    closeSmoothTimeMs: number;
};

/**
 * chat / sincro のモーラ口形に使う非対称スプリング時定数（ミリ秒）。
 * 線形補間や短モーラ短縮による急開・急ブレーキ・2フレーム急閉を抑えつつ、
 * 開く側を速く、閉じる側をやや緩やかにして発話の立ち上がりと語尾の自然さを両立する。
 */
export const CHAT_SPRING_TIMING: CriticalSpringTiming = {
    openSmoothTimeMs: 34,
    closeSmoothTimeMs: 56,
};

/**
 * translate の受信音声口形に使う非対称スプリング時定数（ミリ秒）。
 * 音声解析の遅延を増やしすぎないよう速めに開き、ノイズゲート切替や語尾は滑らかに閉じる。
 */
export const TRANSLATE_SPRING_TIMING: CriticalSpringTiming = {
    openSmoothTimeMs: 24,
    closeSmoothTimeMs: 56,
};

/**
 * 再生音声の RMS を口形の開き幅倍率へ写像する範囲。
 * 極端な入力で口が潰れたり過剰に開いたりしないよう、安全側へクランプする。
 */
export const SPEECH_VOLUME_GAIN = {
    minGain: 0.75,
    maxGain: 1.15,
    minRms: 0.02,
    maxRms: 0.25,
} as const;

// 無音へ収束しきった微小な残留値と速度を0へ丸めるしきい値。
const STOP_EPSILON = 1e-4;

/**
 * 再生音声の実効音量（RMS）から口形開き幅の変調係数を求める。
 * 未供給または非有限の場合は `1` を返し、変調なし時の挙動をそのまま維持する。
 */
export function computeSpeechVolumeGain(rms: number | undefined): number {
    if (rms === undefined || !Number.isFinite(rms)) {
        return 1;
    }
    const span = SPEECH_VOLUME_GAIN.maxRms - SPEECH_VOLUME_GAIN.minRms;
    const normalized = MathUtils.clamp((rms - SPEECH_VOLUME_GAIN.minRms) / span, 0, 1);
    return MathUtils.lerp(SPEECH_VOLUME_GAIN.minGain, SPEECH_VOLUME_GAIN.maxGain, normalized);
}

/**
 * 臨界減衰スプリングの厳密解で1プリセットの状態を進める。
 * 大ステップやフレームレート差でも発散させず、目標値と現在値の大小で開閉時定数を切り替える。
 */
export function stepCriticalSpring(
    current: CriticalSpringState,
    desired: number,
    dtMs: number,
    timing: CriticalSpringTiming,
): CriticalSpringState {
    if (!Number.isFinite(dtMs) || dtMs <= 0) {
        return current;
    }
    const clampedDesired = Number.isFinite(desired) ? MathUtils.clamp(desired, 0, 1) : 0;
    const baseWeight = Number.isFinite(current.weight) ? MathUtils.clamp(current.weight, 0, 1) : 0;
    const baseVelocity = Number.isFinite(current.velocity) ? current.velocity : 0;
    const smoothTimeMs =
        clampedDesired > baseWeight ? timing.openSmoothTimeMs : timing.closeSmoothTimeMs;
    const omega = 2 / Math.max(1e-3, smoothTimeMs);
    const decay = Math.exp(-omega * dtMs);
    const diff = baseWeight - clampedDesired;
    const step = (baseVelocity + omega * diff) * dtMs;
    let nextVelocity = (baseVelocity - omega * step) * decay;
    let nextWeight = clampedDesired + (diff + step) * decay;

    if (!Number.isFinite(nextWeight) || !Number.isFinite(nextVelocity)) {
        return { weight: clampedDesired, velocity: 0 };
    }

    if (nextWeight <= 0) {
        nextWeight = 0;
        nextVelocity = Math.max(0, nextVelocity);
    } else if (nextWeight >= 1) {
        nextWeight = 1;
        nextVelocity = Math.min(0, nextVelocity);
    }
    if (
        clampedDesired === 0 &&
        nextWeight < STOP_EPSILON &&
        Math.abs(nextVelocity) < STOP_EPSILON
    ) {
        nextWeight = 0;
        nextVelocity = 0;
    }

    return { weight: nextWeight, velocity: nextVelocity };
}
