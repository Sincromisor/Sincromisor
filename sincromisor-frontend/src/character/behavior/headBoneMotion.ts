import { MathUtils } from "three";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";
import type { CharacterBehaviorAiSpeechBeatKind } from "./characterBehaviorTypes";

/** 頭部・首へ加算するオイラー角オフセット（ラジアン）。 */
export type HeadRotationOffset = {
    x: number;
    y: number;
    z: number;
};

/** 発話時の表情コードごとの基礎姿勢とビート強度プロファイル。 */
export type HeadSpeechExpressionProfile = {
    intentScale: number;
    beatScale: number;
    pitchRad: number;
    yawRad: number;
    rollRad: number;
};

/** AI 発話に応じた頭部揺れの実行時状態。 */
export type HeadSpeechMotionState = {
    blend: number;
    lastBeatId: number;
    beatStartedAtMs: number | undefined;
    beatIntensity: number;
    beatDirection: number;
};

/** 頭部・首の追従時定数、角度分配比、発話ビート波形の調整値。 */
export const HEAD_MOTION_CONFIG = {
    gazeYawGainRad: MathUtils.degToRad(42),
    gazeYawMaxRad: MathUtils.degToRad(18),
    gazePitchGainRad: MathUtils.degToRad(24),
    gazePitchMaxRad: MathUtils.degToRad(10),
    softYawClampRad: MathUtils.degToRad(45),
    hardYawRejectRad: MathUtils.degToRad(90),
    headFollowTimeConstantMs: 185,
    headFallbackTimeConstantMs: 280,
    neckFollowTimeConstantMs: 320,
    neckFallbackTimeConstantMs: 460,
    cameraHeadTimeConstantMs: 220,
    cameraNeckTimeConstantMs: 360,
    headShareRatio: 0.62,
    neckShareRatio: 0.38,
    speechBlendAttackMs: 240,
    speechBlendReleaseMs: 720,
    speechBeatDurationMs: 560,
    speechBeatAttackRatio: 0.28,
    speechBeatOpenEasePower: 1.8,
    speechBeatFlipProbability: 0.68,
    speechBeatPitchRad: MathUtils.degToRad(1.15),
    speechBeatYawRad: MathUtils.degToRad(1.8),
    speechBeatRollRad: MathUtils.degToRad(0.75),
} as const;

/** AI 発話揺れの初期状態を作成する。 */
export function createHeadSpeechMotionState(): HeadSpeechMotionState {
    return {
        blend: 0,
        lastBeatId: 0,
        beatStartedAtMs: undefined,
        beatIntensity: 0,
        beatDirection: 1,
    };
}

/** 経過時間 `deltaMs` と時定数から独立に収束する一次遅れ補間を 1 ステップ進める。 */
export function stepFirstOrderLag(
    current: number,
    target: number,
    deltaMs: number,
    timeConstantMs: number,
): number {
    const safeCurrent = Number.isFinite(current) ? current : 0;
    if (!Number.isFinite(target) || !Number.isFinite(deltaMs) || deltaMs <= 0) {
        return safeCurrent;
    }
    if (!Number.isFinite(timeConstantMs) || timeConstantMs <= 0) {
        return target;
    }
    const alpha = 1 - Math.exp(-deltaMs / timeConstantMs);
    return safeCurrent + (target - safeCurrent) * alpha;
}

/**
 * 水平回転目標を安全な前方範囲へ制限する。
 * 真後ろ（±90°超）の対象には正面へ戻す目標値（0）を返し、一次遅れで滑らかに復帰させる。
 */
export function clampHeadTargetYaw(ry: number): number {
    if (!Number.isFinite(ry)) {
        return 0;
    }
    if (ry > HEAD_MOTION_CONFIG.hardYawRejectRad || ry < -HEAD_MOTION_CONFIG.hardYawRejectRad) {
        return 0;
    }
    return MathUtils.clamp(
        ry,
        -HEAD_MOTION_CONFIG.softYawClampRad,
        HEAD_MOTION_CONFIG.softYawClampRad,
    );
}

/**
 * AI 発話ビートの進行度（0〜1）から強さを返す非対称カーブ。
 * 速く振り出して緩やかに戻すことで、対称なサイン波より抑揚が自然に見える。
 */
export function evaluateSpeechBeat(progress: number): number {
    if (progress <= 0 || progress >= 1) {
        return 0;
    }
    const attackEnd = HEAD_MOTION_CONFIG.speechBeatAttackRatio;
    if (progress < attackEnd) {
        return Math.sin((progress / attackEnd) * Math.PI * 0.5);
    }
    const releaseDuration = Math.max(1 - attackEnd, 1e-6);
    const u = MathUtils.clamp((progress - attackEnd) / releaseDuration, 0, 1);
    return (1 - u) ** HEAD_MOTION_CONFIG.speechBeatOpenEasePower;
}

/** 次の発話ビートの左右方向（-1 または 1）を決める。機械的な毎回反転を避け、適度に揺らがせる。 */
export function selectSpeechBeatDirection(
    previousDirection: number,
    beatKind: CharacterBehaviorAiSpeechBeatKind | undefined,
    random: () => number = Math.random,
): number {
    const raw = random();
    const value = Number.isFinite(raw) ? MathUtils.clamp(raw, 0, 1) : 0.5;
    if (beatKind === "speech_start") {
        return value < 0.5 ? -1 : 1;
    }
    return value < HEAD_MOTION_CONFIG.speechBeatFlipProbability
        ? -previousDirection
        : previousDirection;
}

/** AI 発話のブレンドとビート進行を 1 フレーム進め、頭部へ加算する回転オフセットを返す。 */
export function advanceHeadSpeechOffset(params: {
    state: HeadSpeechMotionState;
    snapshot: CharacterBehaviorSnapshot;
    nowMs: number;
    deltaMs: number;
    random: () => number;
}): HeadRotationOffset {
    const { state, snapshot, nowMs, deltaMs, random } = params;
    const expression = aiSpeechExpressionProfile(snapshot.aiSpeech.expressionCode);
    const targetBlend = snapshot.aiSpeech.isSpeaking ? expression.intentScale : 0;
    const timeConstantMs =
        targetBlend > state.blend
            ? HEAD_MOTION_CONFIG.speechBlendAttackMs
            : HEAD_MOTION_CONFIG.speechBlendReleaseMs;
    state.blend = stepFirstOrderLag(state.blend, targetBlend, deltaMs, timeConstantMs);

    if (
        snapshot.aiSpeech.isSpeaking &&
        snapshot.aiSpeech.beatId !== state.lastBeatId &&
        snapshot.aiSpeech.beatIntensity > 0
    ) {
        state.lastBeatId = snapshot.aiSpeech.beatId;
        state.beatStartedAtMs = nowMs;
        state.beatDirection = selectSpeechBeatDirection(
            state.beatDirection,
            snapshot.aiSpeech.beatKind,
            random,
        );
        const kindScale =
            snapshot.aiSpeech.beatKind === "speech_start"
                ? 1
                : snapshot.aiSpeech.beatKind === "punctuation"
                  ? 0.5
                  : 0.74;
        state.beatIntensity = MathUtils.clamp(
            snapshot.aiSpeech.beatIntensity * expression.beatScale * kindScale,
            0,
            1,
        );
    }

    const beat = evaluateActiveSpeechBeat(state, nowMs, snapshot.aiSpeech.isSpeaking);
    return {
        x: state.blend * expression.pitchRad - beat * HEAD_MOTION_CONFIG.speechBeatPitchRad,
        y:
            beat * state.beatDirection * HEAD_MOTION_CONFIG.speechBeatYawRad +
            state.blend * expression.yawRad,
        z:
            beat * state.beatDirection * HEAD_MOTION_CONFIG.speechBeatRollRad +
            state.blend * expression.rollRad,
    };
}

function evaluateActiveSpeechBeat(
    state: HeadSpeechMotionState,
    nowMs: number,
    isSpeaking: boolean,
): number {
    if (state.beatStartedAtMs === undefined) {
        return 0;
    }
    const progress = (nowMs - state.beatStartedAtMs) / HEAD_MOTION_CONFIG.speechBeatDurationMs;
    if (progress >= 1 || !isSpeaking) {
        state.beatStartedAtMs = undefined;
        return 0;
    }
    return evaluateSpeechBeat(MathUtils.clamp(progress, 0, 1)) * state.beatIntensity;
}

/** 発話時の感情コードから頭部姿勢の傾きとビート倍率を返す。 */
export function aiSpeechExpressionProfile(
    expressionCode: number | undefined,
): HeadSpeechExpressionProfile {
    switch (expressionCode) {
        case 2:
            return {
                intentScale: 0.58,
                beatScale: 0.52,
                pitchRad: MathUtils.degToRad(1.2),
                yawRad: MathUtils.degToRad(-0.25),
                rollRad: MathUtils.degToRad(-0.5),
            };
        case 3:
            return {
                intentScale: 0.72,
                beatScale: 0.62,
                pitchRad: MathUtils.degToRad(-0.25),
                yawRad: 0,
                rollRad: 0,
            };
        case 4:
            return {
                intentScale: 0.76,
                beatScale: 0.68,
                pitchRad: MathUtils.degToRad(-0.75),
                yawRad: MathUtils.degToRad(0.2),
                rollRad: MathUtils.degToRad(0.45),
            };
        case 5:
            return {
                intentScale: 0.78,
                beatScale: 0.78,
                pitchRad: MathUtils.degToRad(-1.0),
                yawRad: 0,
                rollRad: 0,
            };
        case 1:
            return {
                intentScale: 0.5,
                beatScale: 0.42,
                pitchRad: MathUtils.degToRad(-0.2),
                yawRad: MathUtils.degToRad(0.12),
                rollRad: MathUtils.degToRad(0.28),
            };
        default:
            return {
                intentScale: 0.52,
                beatScale: 0.46,
                pitchRad: MathUtils.degToRad(-0.25),
                yawRad: 0,
                rollRad: 0,
            };
    }
}
