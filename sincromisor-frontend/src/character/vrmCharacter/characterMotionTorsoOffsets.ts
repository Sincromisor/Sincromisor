/**
 * 追跡・合成レイヤー用の体幹・肩ローカル回転オフセットを計算する純粋モジュール。
 *
 * `CharacterMotionTorsoShoulderMotionInput` の値表現と各ボーンのオフセット配分・加算式を保持し、
 * レイヤー組み立て責務を担う `characterMotionTorsoComposerLayer.ts` から計算詳細を切り離す。
 */
import type { MinimalAvatarMotionProfile } from "../avatarProfile/minimalAvatarMotionProfile";
import type { SincroPoseRetargetFrame } from "../retargeting/sincroPoseRetargeter";
import { CHARACTER_IDLE_MOTION_CONFIG } from "./characterMotionConfig";
import type { AiSpeechExpressionMotionProfile } from "./characterMotionExpression";

export type TorsoDistribution = MinimalAvatarMotionProfile["torso"]["distribution"];

type EulerOffset = { x: number; y: number; z: number };

/**
 * 体幹・肩の合成レイヤーが読む演出動作の値。
 *
 * 呼吸・傾聴・AI発話動作と姿勢の変換結果を値として渡す。
 * VRMノードは含めず、基準回転と利用可能なボーン情報は別の入力に分離する。
 */
export type CharacterMotionTorsoShoulderMotionInput = {
    breathWave: number;
    secondaryWave: number;
    sideWave: number;
    intensity: number;
    listening: number;
    backchannelNod: number;
    aiSpeaking: number;
    aiGesture: number;
    aiSpeechBeatDirection: number;
    expression: AiSpeechExpressionMotionProfile;
    motionScale: number;
    pose?: SincroPoseRetargetFrame;
};

/** 演出動作と姿勢フレームの合計回転量を体幹3ボーンの配分比へ分配して返す。 */
export function createDistributedTorsoOffsets(
    motion: CharacterMotionTorsoShoulderMotionInput,
    distribution: TorsoDistribution,
    listeningYaw = 0,
): Record<"spine" | "chest" | "upperChest", EulerOffset> {
    const pitch =
        spinePitchOffset(motion) + mainChestPitchOffset(motion) + upperChestPitchOffset(motion);
    const yaw =
        listeningYaw +
        spineYawOffset(motion) +
        (motion.pose?.upperBody.spine.y ?? 0) +
        (motion.pose?.upperBody.chest.y ?? 0);
    const roll =
        (motion.pose?.upperBody.spine.z ?? 0) +
        mainChestRollOffset(motion) +
        upperChestRollOffset(motion);
    return {
        spine: {
            x: pitch * distribution.spine,
            y: yaw * distribution.spine,
            z: roll * distribution.spine,
        },
        chest: {
            x: pitch * distribution.chest,
            y: yaw * distribution.chest,
            z: roll * distribution.chest,
        },
        upperChest: {
            x: pitch * distribution.upperChest,
            y: yaw * distribution.upperChest,
            z: roll * distribution.upperChest,
        },
    };
}

/** 左肩の正規化ローカル回転オフセットを計算する。 */
export function leftShoulderOffset(options: CharacterMotionTorsoShoulderMotionInput): EulerOffset {
    const shoulderQuieting = 1 - options.listening * 0.35;
    const speechQuieting = 1 - options.aiSpeaking * options.expression.idleQuieting;
    return {
        x: 0,
        y: 0,
        z:
            -options.breathWave *
                CHARACTER_IDLE_MOTION_CONFIG.breath.shoulderLiftRad *
                options.intensity *
                shoulderQuieting *
                options.motionScale +
            options.secondaryWave *
                CHARACTER_IDLE_MOTION_CONFIG.breath.shoulderRollRad *
                options.intensity *
                shoulderQuieting *
                speechQuieting *
                options.motionScale -
            options.aiSpeaking * options.expression.shoulderOpenRad * options.motionScale -
            options.aiGesture *
                CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking.shoulderBeatRad *
                options.motionScale +
            (options.pose?.upperBody.leftShoulder.z ?? 0),
    };
}

/** 右肩の正規化ローカル回転オフセットを計算する。 */
export function rightShoulderOffset(options: CharacterMotionTorsoShoulderMotionInput): EulerOffset {
    const shoulderQuieting = 1 - options.listening * 0.35;
    const speechQuieting = 1 - options.aiSpeaking * options.expression.idleQuieting;
    return {
        x: 0,
        y: 0,
        z:
            options.breathWave *
                CHARACTER_IDLE_MOTION_CONFIG.breath.shoulderLiftRad *
                options.intensity *
                shoulderQuieting *
                options.motionScale +
            options.secondaryWave *
                CHARACTER_IDLE_MOTION_CONFIG.breath.shoulderRollRad *
                options.intensity *
                shoulderQuieting *
                speechQuieting *
                options.motionScale +
            options.aiSpeaking * options.expression.shoulderOpenRad * options.motionScale +
            options.aiGesture *
                CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking.shoulderBeatRad *
                options.motionScale +
            (options.pose?.upperBody.rightShoulder.z ?? 0),
    };
}

// 正規化した体幹の正のX回転で上体を正面の相手側へ傾ける。
function spinePitchOffset(options: CharacterMotionTorsoShoulderMotionInput): number {
    return (
        -options.breathWave *
            CHARACTER_IDLE_MOTION_CONFIG.breath.spinePitchRad *
            options.intensity *
            options.motionScale +
        options.listening *
            CHARACTER_IDLE_MOTION_CONFIG.listening.spineLeanRad *
            options.motionScale +
        options.backchannelNod *
            CHARACTER_IDLE_MOTION_CONFIG.listening.nodSpinePitchRad *
            options.motionScale +
        options.aiSpeaking * options.expression.spinePitchRad * options.motionScale
    );
}

function spineYawOffset(options: CharacterMotionTorsoShoulderMotionInput): number {
    return (
        options.sideWave *
            CHARACTER_IDLE_MOTION_CONFIG.balance.spineYawRad *
            options.intensity *
            options.motionScale +
        options.aiGesture *
            options.aiSpeechBeatDirection *
            CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking.spineBeatYawRad *
            options.motionScale
    );
}

function mainChestPitchOffset(options: CharacterMotionTorsoShoulderMotionInput): number {
    return (
        -options.breathWave *
            CHARACTER_IDLE_MOTION_CONFIG.breath.chestPitchRad *
            options.intensity *
            options.motionScale +
        options.listening *
            CHARACTER_IDLE_MOTION_CONFIG.listening.chestLeanRad *
            options.motionScale +
        options.backchannelNod *
            CHARACTER_IDLE_MOTION_CONFIG.listening.nodChestPitchRad *
            options.motionScale +
        options.aiSpeaking * options.expression.chestPitchRad * options.motionScale -
        options.aiGesture *
            CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking.chestBeatPitchRad *
            options.motionScale
    );
}

function upperChestPitchOffset(options: CharacterMotionTorsoShoulderMotionInput): number {
    return (
        -options.breathWave *
            CHARACTER_IDLE_MOTION_CONFIG.breath.upperChestPitchRad *
            options.intensity *
            options.motionScale +
        options.listening *
            CHARACTER_IDLE_MOTION_CONFIG.listening.upperChestLeanRad *
            options.motionScale +
        options.backchannelNod *
            CHARACTER_IDLE_MOTION_CONFIG.listening.nodChestPitchRad *
            0.55 *
            options.motionScale +
        options.aiSpeaking * options.expression.upperChestPitchRad * options.motionScale -
        options.aiGesture *
            CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking.chestBeatPitchRad *
            0.65 *
            options.motionScale
    );
}

function mainChestRollOffset(options: CharacterMotionTorsoShoulderMotionInput): number {
    return (
        options.secondaryWave *
            CHARACTER_IDLE_MOTION_CONFIG.breath.chestRollRad *
            options.intensity *
            options.motionScale +
        (options.pose?.upperBody.chest.z ?? 0)
    );
}

function upperChestRollOffset(options: CharacterMotionTorsoShoulderMotionInput): number {
    return (
        -options.secondaryWave *
            CHARACTER_IDLE_MOTION_CONFIG.breath.chestRollRad *
            0.65 *
            options.intensity *
            options.motionScale +
        options.aiSpeaking * options.expression.upperChestRollRad * options.motionScale +
        (options.pose?.upperBody.chest.z ?? 0) * 0.45
    );
}
