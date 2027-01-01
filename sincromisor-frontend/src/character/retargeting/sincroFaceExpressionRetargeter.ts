import { MathUtils } from "three";
import { clamp01 } from "./sincroFaceRetargetMath";
import {
    DEFAULT_SINCRO_FACE_RETARGET_CONFIG,
    type SincroFaceRetargetConfig,
    type SincroFaceRetargetedExpressions,
} from "./sincroFaceRetargetTypes";

const MOUTH_OPEN_KEYS = ["jawOpen", "mouthOpen"] as const;
const MOUTH_CLOSE_KEYS = ["mouthClose"] as const;
const MOUTH_FUNNEL_KEYS = ["mouthFunnel"] as const;
const MOUTH_PUCKER_KEYS = ["mouthPucker"] as const;
const MOUTH_SMILE_LEFT_KEYS = ["mouthSmileLeft"] as const;
const MOUTH_SMILE_RIGHT_KEYS = ["mouthSmileRight"] as const;
const EYE_BLINK_LEFT_KEYS = ["eyeBlinkLeft"] as const;
const EYE_BLINK_RIGHT_KEYS = ["eyeBlinkRight"] as const;
const EYE_LOOK_LEFT_KEYS = ["eyeLookOutLeft", "eyeLookInRight"] as const;
const EYE_LOOK_RIGHT_KEYS = ["eyeLookInLeft", "eyeLookOutRight"] as const;
const EYE_LOOK_UP_KEYS = ["eyeLookUpLeft", "eyeLookUpRight"] as const;
const EYE_LOOK_DOWN_KEYS = ["eyeLookDownLeft", "eyeLookDownRight"] as const;

type SincroFaceExpressionRetargetConfig = Pick<
    SincroFaceRetargetConfig,
    "expressionDeadband" | "blinkCalibration" | "smileHysteresis"
>;

/** 笑顔ヒステリシスの評価結果。 */
export type SincroSmileHysteresisResult = {
    active: boolean;
    happy: number;
};

/**
 * 笑顔入力（0〜1）へ ON/OFF ヒステリシスを適用し、境界付近のちらつきを抑えた `happy` 重みを返す。
 *
 * `onThreshold` を超えたら ON になり、`offThreshold` を下回るまで ON を維持する。
 * ON 中は `offThreshold..1` を smoothstep で `0..maxIntensity` へ写像して境界段差を抑える。
 */
export function evaluateSmileHysteresis(
    rawSmile: number,
    config: SincroFaceRetargetConfig["smileHysteresis"],
    previousActive: boolean,
): SincroSmileHysteresisResult {
    const clamped = clamp01(rawSmile);
    const offThreshold = clamp01(config.offThreshold);
    const onThreshold = Math.max(offThreshold + 0.001, clamp01(config.onThreshold));
    const maxIntensity = clamp01(config.maxIntensity);
    const active = previousActive ? clamped >= offThreshold : clamped > onThreshold;
    if (!active) {
        return { active: false, happy: 0 };
    }
    const normalized = MathUtils.clamp(
        (clamped - offThreshold) / Math.max(0.001, 1 - offThreshold),
        0,
        1,
    );
    const eased = normalized * normalized * (3 - 2 * normalized);
    return { active: true, happy: clamp01(eased * maxIntensity) };
}

/**
 * 左右の笑顔ブレンドシェイプ平均と前回状態から、ヒステリシス適用済みの `happy` 状態を返す。
 */
export function resolveSincroSmileHysteresis(
    blendshapes: Record<string, number>,
    config: SincroFaceRetargetConfig["smileHysteresis"],
    previousActive: boolean,
): SincroSmileHysteresisResult {
    return evaluateSmileHysteresis(computeSmileInput(blendshapes), config, previousActive);
}

/**
 * MediaPipe ブレンドシェイプから VRM 標準表現の目標値を算出する。
 *
 * 第3引数 `previousSmileActive` に前フレームの笑顔ヒステリシス状態を渡すことで、
 * 境界揺らぎによる `happy` の細かいオン・オフ反転を抑える（省略時は `false`）。
 */
export function retargetSincroFaceExpressions(
    blendshapes: Record<string, number>,
    config: SincroFaceExpressionRetargetConfig = DEFAULT_SINCRO_FACE_RETARGET_CONFIG,
    previousSmileActive = false,
): SincroFaceRetargetedExpressions {
    const blinkLeft = calibrateBlink(
        maxBlendshape(blendshapes, EYE_BLINK_LEFT_KEYS),
        config.blinkCalibration,
    );
    const blinkRight = calibrateBlink(
        maxBlendshape(blendshapes, EYE_BLINK_RIGHT_KEYS),
        config.blinkCalibration,
    );
    const mouthShape = retargetMouthShape(blendshapes);
    const smile = evaluateSmileHysteresis(
        mouthShape.smile,
        config.smileHysteresis,
        previousSmileActive,
    );

    return {
        blink: Math.max(blinkLeft, blinkRight),
        blinkLeft,
        blinkRight,
        ...retargetEyeLookExpressions(blendshapes, config.expressionDeadband),
        happy: smile.happy,
        ...retargetMouthExpressions(mouthShape, config.expressionDeadband),
    };
}

function retargetEyeLookExpressions(
    blendshapes: Record<string, number>,
    expressionDeadband: number,
): Pick<SincroFaceRetargetedExpressions, "lookLeft" | "lookRight" | "lookUp" | "lookDown"> {
    return {
        lookLeft: applyExpressionDeadband(
            maxBlendshape(blendshapes, EYE_LOOK_LEFT_KEYS),
            expressionDeadband,
        ),
        lookRight: applyExpressionDeadband(
            maxBlendshape(blendshapes, EYE_LOOK_RIGHT_KEYS),
            expressionDeadband,
        ),
        lookUp: applyExpressionDeadband(
            maxBlendshape(blendshapes, EYE_LOOK_UP_KEYS),
            expressionDeadband,
        ),
        lookDown: applyExpressionDeadband(
            maxBlendshape(blendshapes, EYE_LOOK_DOWN_KEYS),
            expressionDeadband,
        ),
    };
}

type SincroFaceMouthShape = {
    funnel: number;
    openness: number;
    rounded: number;
    smile: number;
    spread: number;
};

function computeSmileInput(blendshapes: Record<string, number>): number {
    return (
        (maxBlendshape(blendshapes, MOUTH_SMILE_LEFT_KEYS) +
            maxBlendshape(blendshapes, MOUTH_SMILE_RIGHT_KEYS)) /
        2
    );
}

function retargetMouthShape(blendshapes: Record<string, number>): SincroFaceMouthShape {
    const jawOpen = maxBlendshape(blendshapes, MOUTH_OPEN_KEYS);
    const mouthClose = maxBlendshape(blendshapes, MOUTH_CLOSE_KEYS);
    const funnel = maxBlendshape(blendshapes, MOUTH_FUNNEL_KEYS);
    const pucker = maxBlendshape(blendshapes, MOUTH_PUCKER_KEYS);
    const smile = computeSmileInput(blendshapes);
    const openness = MathUtils.clamp(jawOpen * (1 - mouthClose * 0.72), 0, 1);
    const rounded = Math.max(funnel, pucker);

    return {
        funnel,
        openness,
        rounded,
        smile,
        spread: smile * (1 - rounded * 0.5),
    };
}

function retargetMouthExpressions(
    mouthShape: SincroFaceMouthShape,
    expressionDeadband: number,
): Pick<SincroFaceRetargetedExpressions, "aa" | "ih" | "ou" | "ee" | "oh"> {
    const { funnel, openness, rounded, spread } = mouthShape;

    return {
        aa: applyExpressionDeadband(openness * (1 - rounded * 0.45), expressionDeadband),
        ih: applyExpressionDeadband(spread * 0.72 + openness * spread * 0.18, expressionDeadband),
        ou: applyExpressionDeadband(rounded * (0.35 + openness * 0.25), expressionDeadband),
        ee: applyExpressionDeadband(spread * 0.82, expressionDeadband),
        oh: applyExpressionDeadband(
            Math.max(funnel * 0.78, openness * rounded * 0.72),
            expressionDeadband,
        ),
    };
}

function maxBlendshape(blendshapes: Record<string, number>, keys: readonly string[]): number {
    let value = 0;
    for (const key of keys) {
        value = Math.max(value, clamp01(blendshapes[key] ?? 0));
    }
    return value;
}

function applyExpressionDeadband(value: number, deadband: number): number {
    const clamped = clamp01(value);
    if (clamped <= deadband) {
        return 0;
    }
    return MathUtils.clamp((clamped - deadband) / (1 - deadband), 0, 1);
}

function calibrateBlink(
    value: number,
    calibration: SincroFaceRetargetConfig["blinkCalibration"],
): number {
    const clamped = clamp01(value);
    if (clamped <= calibration.openThreshold) {
        return 0;
    }
    if (clamped >= calibration.closeThreshold) {
        return 1;
    }

    // MediaPipe の blink score は開眼時も閉眼時も端まで届きにくい。
    // しきい値間を smoothstep 化し、gamma で閉じ始めの反応を少し強める。
    const normalized =
        (clamped - calibration.openThreshold) /
        Math.max(0.001, calibration.closeThreshold - calibration.openThreshold);
    const eased = normalized * normalized * (3 - 2 * normalized);
    return MathUtils.clamp(eased ** calibration.gamma, 0, 1);
}
