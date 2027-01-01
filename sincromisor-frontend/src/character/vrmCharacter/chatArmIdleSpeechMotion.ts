/**
 * 通常会話（`chat`）モードの左右腕（上腕・前腕・手首）の待機揺れと発話ジェスチャーを計算する純粋モジュール。
 *
 * `CHARACTER_ARM_REST_POSE` を基準とし、体幹・肩の呼吸遅延からさらに
 * 上腕 → 前腕 → 手首の順で位相差を付けて呼吸と 1D fBm ノイズを伝播させる。
 * AI 発話時は肘を軸にした弧の軌道（Arc）を意識し、上腕の持ち上げ・開き、前腕の屈曲・回内/回外、
 * 手首の柔らかな返しをそれぞれ遅延したジェスチャー強度で合成する。
 */
import { CHARACTER_ARM_REST_POSE, CHARACTER_IDLE_MOTION_CONFIG } from "./characterMotionConfig";
import type { ChatArmGestureVector, ChatSpeechMotionSample } from "./chatSpeechMotionState";
import { sampleOrganicBreathState } from "./chatTorsoIdleMotion";
import { sampleMotionNoise } from "./organicMotionNoise";

type EulerOffset = { x: number; y: number; z: number };

/** `chat` モードの代替姿勢層に適用する左右腕の正規化ローカル回転（ラジアン）。 */
export type ChatArmPoseOffsets = {
    leftUpperArm: EulerOffset;
    leftLowerArm: EulerOffset;
    leftHand: EulerOffset;
    rightUpperArm: EulerOffset;
    rightLowerArm: EulerOffset;
    rightHand: EulerOffset;
};

// 左右と各関節でノイズチャンネルを分離し、両腕が完全な鏡像反復にならないようにする。
const LEFT_UPPER_NOISE_CHANNEL = 61;
const LEFT_LOWER_NOISE_CHANNEL = 67;
const LEFT_HAND_NOISE_CHANNEL = 71;
const RIGHT_UPPER_NOISE_CHANNEL = 73;
const RIGHT_LOWER_NOISE_CHANNEL = 79;
const RIGHT_HAND_NOISE_CHANNEL = 83;

/**
 * 指定時刻・動作強度・AI 発話モーション値から左右腕の正規化ローカル姿勢を返す。
 *
 * `motionScale` が `0` または非有限値の場合は揺れとジェスチャーを加えず、
 * 固定の `CHARACTER_ARM_REST_POSE` をそのまま返す。
 */
export function computeChatArmPose(
    elapsedSeconds: number,
    motionScale: number,
    speech?: ChatSpeechMotionSample,
): ChatArmPoseOffsets {
    if (!Number.isFinite(motionScale) || motionScale === 0) {
        return createRestArmPose();
    }
    const left = computeSideArmPose(
        "left",
        elapsedSeconds,
        motionScale,
        speech?.leftArmGesture,
        speech,
    );
    const right = computeSideArmPose(
        "right",
        elapsedSeconds,
        motionScale,
        speech?.rightArmGesture,
        speech,
    );
    return {
        leftUpperArm: left.upperArm,
        leftLowerArm: left.lowerArm,
        leftHand: left.hand,
        rightUpperArm: right.upperArm,
        rightLowerArm: right.lowerArm,
        rightHand: right.hand,
    };
}

function createRestArmPose(): ChatArmPoseOffsets {
    return {
        leftUpperArm: { ...CHARACTER_ARM_REST_POSE.left.upperArm },
        leftLowerArm: { ...CHARACTER_ARM_REST_POSE.left.lowerArm },
        leftHand: { ...CHARACTER_ARM_REST_POSE.left.hand },
        rightUpperArm: { ...CHARACTER_ARM_REST_POSE.right.upperArm },
        rightLowerArm: { ...CHARACTER_ARM_REST_POSE.right.lowerArm },
        rightHand: { ...CHARACTER_ARM_REST_POSE.right.hand },
    };
}

function computeSideArmPose(
    side: "left" | "right",
    elapsedSeconds: number,
    motionScale: number,
    gesture: ChatArmGestureVector | undefined,
    speech: ChatSpeechMotionSample | undefined,
): { upperArm: EulerOffset; lowerArm: EulerOffset; hand: EulerOffset } {
    const isLeft = side === "left";
    const sign = isLeft ? 1 : -1;
    const rest = isLeft ? CHARACTER_ARM_REST_POSE.left : CHARACTER_ARM_REST_POSE.right;
    const breath = CHARACTER_IDLE_MOTION_CONFIG.breath;
    const arms = CHARACTER_IDLE_MOTION_CONFIG.arms;

    const upperDelay = breath.shoulderPhaseDelaySeconds + arms.upperArmPhaseDelaySeconds;
    const lowerDelay = upperDelay + arms.lowerArmPhaseDelaySeconds;
    const handDelay = lowerDelay + arms.handPhaseDelaySeconds;

    const upperBreath = sampleOrganicBreathState(elapsedSeconds - upperDelay);
    const lowerBreath = sampleOrganicBreathState(elapsedSeconds - lowerDelay);
    const handBreath = sampleOrganicBreathState(elapsedSeconds - handDelay);

    const upperNoise = sampleMotionNoise(
        elapsedSeconds - upperDelay,
        arms.noiseFrequencyHz,
        isLeft ? LEFT_UPPER_NOISE_CHANNEL : RIGHT_UPPER_NOISE_CHANNEL,
        2,
    );
    const lowerNoise = sampleMotionNoise(
        elapsedSeconds - lowerDelay,
        arms.noiseFrequencyHz,
        isLeft ? LEFT_LOWER_NOISE_CHANNEL : RIGHT_LOWER_NOISE_CHANNEL,
        2,
    );
    const handNoise = sampleMotionNoise(
        elapsedSeconds - handDelay,
        arms.noiseFrequencyHz,
        isLeft ? LEFT_HAND_NOISE_CHANNEL : RIGHT_HAND_NOISE_CHANNEL,
        2,
    );

    const idleQuieting = speech ? 1 - speech.aiSpeaking * speech.torsoExpression.idleQuieting : 1;
    const idleScale = motionScale * idleQuieting;

    const upperIdle = (upperBreath.breathWave * 0.55 + upperNoise * 0.45) * arms.upperArmSwayRad;
    const lowerIdle = (lowerBreath.secondaryWave * 0.45 + lowerNoise * 0.55) * arms.lowerArmSwayRad;
    const handIdle = (handBreath.secondaryWave * 0.4 + handNoise * 0.6) * arms.wristSwayRad;

    const expr = speech?.armExpression;
    const upperGesture = gesture?.upperArm ?? 0;
    const lowerGesture = gesture?.lowerArm ?? 0;
    const handGesture = gesture?.hand ?? 0;

    const liftRad =
        upperGesture * arms.speechUpperArmLiftRad * (expr?.liftScale ?? 0) * motionScale;
    const openRad =
        upperGesture * arms.speechUpperArmOpenRad * (expr?.openScale ?? 0) * motionScale;
    const flexRad =
        lowerGesture * arms.speechLowerArmFlexRad * (expr?.flexScale ?? 0) * motionScale;
    const wristRad = handGesture * arms.speechWristRollRad * (expr?.wristScale ?? 0) * motionScale;

    // 正規化 VRM 座標（左腕 +X / 右腕 -X / 前方 +Z）で、上腕は前方への持ち上げとわずかな外開き、
    // 前腕は肘の屈曲・回外、手首は弧の終端で柔らかく返す回転配分にする。
    return {
        upperArm: {
            x: normalizeZero(
                rest.upperArm.x - liftRad + upperNoise * arms.upperArmSwayRad * 0.25 * idleScale,
            ),
            y: normalizeZero(rest.upperArm.y + sign * openRad * 0.65),
            z: normalizeZero(rest.upperArm.z + sign * (upperIdle * idleScale + openRad)),
        },
        lowerArm: {
            x: normalizeZero(rest.lowerArm.x - flexRad * arms.speechLowerArmArcPitchRatio),
            y: normalizeZero(rest.lowerArm.y - sign * (lowerIdle * idleScale + flexRad)),
            z: normalizeZero(
                rest.lowerArm.z +
                    sign *
                        (lowerBreath.sideWave * arms.lowerArmSwayRad * 0.3 * idleScale +
                            flexRad * 0.2),
            ),
        },
        hand: {
            x: normalizeZero(rest.hand.x - wristRad * arms.speechHandArcPitchRatio),
            y: normalizeZero(rest.hand.y + sign * handNoise * arms.wristSwayRad * 0.35 * idleScale),
            z: normalizeZero(rest.hand.z - sign * (handIdle * idleScale + wristRad)),
        },
    };
}

function normalizeZero(value: number): number {
    return value === 0 ? 0 : value;
}
