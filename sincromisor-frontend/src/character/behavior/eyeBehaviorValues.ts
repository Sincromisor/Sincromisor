import type { VRMExpressionPresetName } from "@pixiv/three-vrm";
import type { Euler, Object3D } from "three";
import { MathUtils } from "three";
import type { CharacterInteractionState } from "./characterBehaviorState";

export type EyeBoneName = "leftEye" | "rightEye";

export type EyeBone = {
    node: Object3D;
    baseRotation: Euler;
};

export type EyeTarget = {
    x: number;
    y: number;
};

export const LOOK_PRESETS: VRMExpressionPresetName[] = [
    "lookLeft",
    "lookRight",
    "lookUp",
    "lookDown",
];

export const BLINK_PRESETS: VRMExpressionPresetName[] = ["blink", "blinkLeft", "blinkRight"];

export const EYE_BEHAVIOR_CONFIG = {
    maxHorizontalRad: MathUtils.degToRad(13),
    maxVerticalRad: MathUtils.degToRad(8),
    expressionHorizontalScale: 2.35,
    expressionVerticalScale: 2.8,
    microsaccadeAmplitude: 0.012,
    attentionMicrosaccadeAmplitude: 0.007,
    thinkingAversionOffsetX: -0.075,
    thinkingAversionOffsetY: 0.035,
    // 眼球は頭部（約185ms）や首（約320ms）より十分速く動かし、目先行の自然な追従にする。
    smoothingTimeConstantMs: 50,
    fallbackSmoothingTimeConstantMs: 140,
    blinkDurationMs: 170,
    blinkCloseRatio: 0.28,
    blinkHoldRatio: 0.12,
    blinkOpenEasePower: 1.7,
    doubleBlinkProbability: 0.12,
    doubleBlinkGapMinMs: 90,
    doubleBlinkGapMaxMs: 170,
    // 通常のマイクロサッカード（0.007〜0.012）では発火させず、明確な視線移動だけ誘発対象にする。
    saccadeBlinkThreshold: 0.045,
    saccadeBlinkProbability: 0.35,
    saccadeBlinkCooldownMs: 900,
    // 15fps 静止待機などフレーム間隔が長い環境で 2 フレーム飛びを抑えるための持続時間補正。
    lowFpsFrameIntervalThresholdMs: 42,
    lowFpsBlinkFrameTarget: 4.2,
    lowFpsBlinkMaxDurationMs: 290,
    surprisedBlinkSuppressMs: 950,
} as const;

/** 思考時の視線外し方向候補。先頭要素は既定の左上方向とする。 */
export const THINKING_AVERSION_PRESETS: readonly EyeTarget[] = [
    {
        x: EYE_BEHAVIOR_CONFIG.thinkingAversionOffsetX,
        y: EYE_BEHAVIOR_CONFIG.thinkingAversionOffsetY,
    },
    { x: 0.075, y: 0.035 },
    { x: -0.055, y: 0.048 },
    { x: 0.055, y: 0.048 },
    { x: 0, y: 0.055 },
] as const;

export const BLINK_INTERVAL_BY_STATE: Record<
    CharacterInteractionState,
    { minMs: number; meanMs: number; maxMs: number }
> = {
    idle: { minMs: 1200, meanMs: 4200, maxMs: 9000 },
    attending: { minMs: 1400, meanMs: 4600, maxMs: 9500 },
    user_speaking: { minMs: 1600, meanMs: 5200, maxMs: 10500 },
    thinking: { minMs: 800, meanMs: 2400, maxMs: 5200 },
    ai_speaking: { minMs: 1100, meanMs: 3400, maxMs: 7200 },
    face_lost: { minMs: 1100, meanMs: 3600, maxMs: 7500 },
    error_or_disconnected: { minMs: 1000, meanMs: 3200, maxMs: 6800 },
};
