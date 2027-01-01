import { describe, expect, it } from "vitest";
import { getArmSpeechExpressionProfile } from "../armBoneSpeechGesture";
import { CHARACTER_ARM_REST_POSE } from "../characterMotionConfig";
import { getAiSpeechExpressionMotionProfile } from "../characterMotionExpression";
import { computeChatArmPose } from "../chatArmIdleSpeechMotion";
import type { ChatSpeechMotionSample } from "../chatSpeechMotionState";

function createSpeechSample(
    overrides: Partial<ChatSpeechMotionSample> = {},
): ChatSpeechMotionSample {
    return {
        aiSpeaking: 0.8,
        aiGesture: 0.7,
        aiSpeechBeatDirection: 1,
        leftArmGesture: { upperArm: 0.3, lowerArm: 0.2, hand: 0.1 },
        rightArmGesture: { upperArm: 0.9, lowerArm: 0.65, hand: 0.5 },
        torsoExpression: getAiSpeechExpressionMotionProfile(4),
        armExpression: getArmSpeechExpressionProfile(4),
        ...overrides,
    };
}

describe("computeChatArmPose", () => {
    it("motionScale=0 のときは待機揺れ・発話ジェスチャーを加えず固定 rest pose を返す", () => {
        const pose = computeChatArmPose(2.4, 0, createSpeechSample());
        expect(pose.leftUpperArm).toEqual(CHARACTER_ARM_REST_POSE.left.upperArm);
        expect(pose.leftLowerArm).toEqual(CHARACTER_ARM_REST_POSE.left.lowerArm);
        expect(pose.leftHand).toEqual(CHARACTER_ARM_REST_POSE.left.hand);
        expect(pose.rightUpperArm).toEqual(CHARACTER_ARM_REST_POSE.right.upperArm);
        expect(pose.rightLowerArm).toEqual(CHARACTER_ARM_REST_POSE.right.lowerArm);
        expect(pose.rightHand).toEqual(CHARACTER_ARM_REST_POSE.right.hand);
    });

    it("待機揺れは時間で滑らかに変化し、左右が完全鏡像の固定反復にならない", () => {
        const p1 = computeChatArmPose(1.0, 1);
        const p2 = computeChatArmPose(2.5, 1);

        expect(p1.leftUpperArm.z).not.toBeCloseTo(p2.leftUpperArm.z, 5);
        expect(p1.leftLowerArm.y).not.toBeCloseTo(p2.leftLowerArm.y, 5);
        expect(p1.leftHand.z).not.toBeCloseTo(p2.leftHand.z, 5);

        const leftDelta = p1.leftUpperArm.z - CHARACTER_ARM_REST_POSE.left.upperArm.z;
        const rightDelta = p1.rightUpperArm.z - CHARACTER_ARM_REST_POSE.right.upperArm.z;
        expect(leftDelta).not.toBeCloseTo(-rightDelta, 5);
    });

    it("発話ジェスチャー時は上腕の持ち上げ・開き、前腕の屈曲、手首の返しを弧の軌道として配分する", () => {
        const t = 1.5;
        const idle = computeChatArmPose(t, 1);
        const speech = computeChatArmPose(t, 1, createSpeechSample());

        // 右腕が利き側なので、前方への持ち上げ（-X）・外開き（-Z, -Y）が大きい。
        expect(speech.rightUpperArm.x).toBeLessThan(idle.rightUpperArm.x);
        expect(speech.rightUpperArm.y).toBeLessThan(idle.rightUpperArm.y);
        expect(speech.rightUpperArm.z).toBeLessThan(idle.rightUpperArm.z);

        // 前腕は肘の屈曲（+Y）と弧を補う pitches（-X）を伴い、手首はフォロースルー（+Z, -X）を返す。
        expect(speech.rightLowerArm.y).toBeGreaterThan(idle.rightLowerArm.y);
        expect(speech.rightLowerArm.x).toBeLessThan(idle.rightLowerArm.x);
        expect(speech.rightHand.z).toBeGreaterThan(idle.rightHand.z);
        expect(speech.rightHand.x).toBeLessThan(idle.rightHand.x);

        // 利き側（右）の変化量が非利き側（左）を上回る。
        const rightLift = Math.abs(speech.rightUpperArm.x - idle.rightUpperArm.x);
        const leftLift = Math.abs(speech.leftUpperArm.x - idle.leftUpperArm.x);
        expect(rightLift).toBeGreaterThan(leftLift);
    });
});
