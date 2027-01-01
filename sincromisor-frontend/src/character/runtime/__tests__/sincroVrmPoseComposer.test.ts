import { MathUtils } from "three";
import { describe, expect, it, vi } from "vitest";
import {
    createHand,
    createIntent,
    createProfile,
    emptyFingerChains,
    PROFILE as FULL_PROFILE,
} from "../../motionIntent/__tests__/fingerCurlPoseLayerTestFixtures";
import { NEUTRAL_POSE_FRAME } from "../../retargeting/sincroPoseRetargetTypes";
import {
    COMPLETE_PROFILE,
    eulerQuaternion,
    expectNormalizedQuaternion,
} from "../../vrmPose/__tests__/vrmPoseComposerTestHelpers";
import { compose, SincroVrmPoseComposerService } from "../sincroVrmPoseComposer";

describe("SincroVrmPoseComposerService", () => {
    it("返却境界だけを複製し、返却値の変更を同時刻の再取得と次フレームへ持ち込まない", () => {
        const service = new SincroVrmPoseComposerService();
        const control = new SincroVrmPoseComposerService();
        const input = {
            frame: createActiveFrame(0),
            profile: COMPLETE_PROFILE,
            deltaSeconds: 1 / 60,
            mediaTimeMs: 1000,
        };
        const expected = control.compose(input);
        const clone = vi.spyOn(globalThis, "structuredClone");
        let first: ReturnType<typeof service.compose>;
        try {
            first = service.compose(input);
            expect(clone).toHaveBeenCalledTimes(1);
        } finally {
            clone.mockRestore();
        }
        if (!first.result) throw new Error("Expected available pose");
        first.result.finalPose.leftUpperArm = eulerQuaternion(Math.PI, 0, 0);
        first.result.ownedBones.length = 0;
        first.warnings.push("consumer_change");
        expect(service.compose(input)).toEqual(expected);

        const nextInput = {
            ...input,
            frame: createActiveFrame(Math.PI),
            mediaTimeMs: 1016,
        };
        const next = service.compose(nextInput);
        expect(next).toEqual(control.compose(nextInput));
        expect(next.result?.clampedBones).toContainEqual(
            expect.objectContaining({ bone: "leftUpperArm", reason: "angular_velocity" }),
        );
        expect(expected.result?.finalPose.leftUpperArm).toEqual(eulerQuaternion(0, 0, 0));
    });

    it("returns status without result when input is not ready", () => {
        const service = new SincroVrmPoseComposerService();

        expect(service.compose({ profile: COMPLETE_PROFILE }).result).toBeUndefined();
        expect(service.compose({ profile: COMPLETE_PROFILE }).status).toBe("not_ready");
        expect(service.compose({ frame: createActiveFrame() }).status).toBe("missing_profile");
        expect(
            service.compose({
                frame: createActiveFrame(),
                profile: COMPLETE_PROFILE,
                deltaSeconds: -1,
            }),
        ).toEqual({
            status: "invalid_input",
            warnings: ["delta_seconds_invalid"],
        });
    });

    it("通常会話では胸・肩と左右腕に待機揺れを重ね、動作強度ゼロで基準姿勢へ戻す", () => {
        const pose = (elapsedSeconds: number, motionScale?: number) =>
            new SincroVrmPoseComposerService().compose({
                profile: COMPLETE_PROFILE,
                frame: NEUTRAL_POSE_FRAME,
                chatTorso: motionScale === undefined ? undefined : { elapsedSeconds, motionScale },
            });
        const baseline = pose(1);
        const inhale = pose(1, 1);
        const exhale = pose(3, 1);
        expect(inhale.result?.finalPose.chest?.x).toBeLessThan(
            exhale.result?.finalPose.chest?.x ?? 0,
        );
        expect(inhale.result?.finalPose.leftShoulder).not.toEqual(
            exhale.result?.finalPose.leftShoulder,
        );
        expect(inhale.result?.finalPose.leftUpperArm).not.toEqual(
            baseline.result?.finalPose.leftUpperArm,
        );
        expect(inhale.result?.finalPose.leftLowerArm).not.toEqual(
            exhale.result?.finalPose.leftLowerArm,
        );
        expect(pose(1, 0).result?.finalPose).toEqual(baseline.result?.finalPose);
        expect(inhale.warnings).toEqual(baseline.warnings);
    });

    it("通常会話の AI 発話入力で体幹・肩と腕が連動し、追跡有効時は追跡層が腕を優先所有する", () => {
        const chatService = new SincroVrmPoseComposerService();
        const idleService = new SincroVrmPoseComposerService();
        const aiSpeech = {
            isSpeaking: true,
            expressionCode: 4,
            beatId: 5,
            beatKind: "speech_start" as const,
            beatIntensity: 1,
            allowAiSpeechGesture: true,
        };
        let chatSpeaking = chatService.compose({
            profile: COMPLETE_PROFILE,
            frame: NEUTRAL_POSE_FRAME,
            deltaSeconds: 0.05,
            chatTorso: { elapsedSeconds: 1.0, motionScale: 1, aiSpeech },
        });
        let chatIdle = idleService.compose({
            profile: COMPLETE_PROFILE,
            frame: NEUTRAL_POSE_FRAME,
            deltaSeconds: 0.05,
            chatTorso: { elapsedSeconds: 1.0, motionScale: 1 },
        });
        // ビート開始からピーク付近まで進める。
        for (let i = 1; i <= 5; i += 1) {
            chatSpeaking = chatService.compose({
                profile: COMPLETE_PROFILE,
                frame: NEUTRAL_POSE_FRAME,
                deltaSeconds: 0.05,
                chatTorso: { elapsedSeconds: 1.0 + i * 0.05, motionScale: 1, aiSpeech },
            });
            chatIdle = idleService.compose({
                profile: COMPLETE_PROFILE,
                frame: NEUTRAL_POSE_FRAME,
                deltaSeconds: 0.05,
                chatTorso: { elapsedSeconds: 1.0 + i * 0.05, motionScale: 1 },
            });
        }

        expect(chatSpeaking.result?.finalPose.chest).not.toEqual(chatIdle.result?.finalPose.chest);
        expect(chatSpeaking.result?.finalPose.leftUpperArm).not.toEqual(
            chatIdle.result?.finalPose.leftUpperArm,
        );
        expect(chatSpeaking.result?.finalPose.rightUpperArm).not.toEqual(
            chatIdle.result?.finalPose.rightUpperArm,
        );

        // sincro 追跡有効時は、chatTorso が併存しても追跡層が腕を上書きし chat 腕動作が漏れない。
        const tracked = new SincroVrmPoseComposerService().compose({
            profile: COMPLETE_PROFILE,
            frame: createActiveFrame(0.45),
            deltaSeconds: 1 / 60,
        });
        expectNormalizedQuaternion(
            tracked.result?.finalPose.leftUpperArm,
            eulerQuaternion(0.45, 0, 0),
        );
        const trackedWithChat = new SincroVrmPoseComposerService().compose({
            profile: COMPLETE_PROFILE,
            frame: createActiveFrame(0.45),
            deltaSeconds: 1 / 60,
            chatTorso: { elapsedSeconds: 1.2, motionScale: 1, aiSpeech },
        });
        expectNormalizedQuaternion(
            trackedWithChat.result?.finalPose.leftUpperArm,
            eulerQuaternion(0.45, 0, 0),
        );
        expect(trackedWithChat.result?.finalPose.leftUpperArm).toEqual(
            tracked.result?.finalPose.leftUpperArm,
        );
    });

    it("uses the lowered arm rest pose when tracking is inactive", () => {
        const result = new SincroVrmPoseComposerService().compose({
            frame: NEUTRAL_POSE_FRAME,
            profile: COMPLETE_PROFILE,
            deltaSeconds: 1 / 60,
        });

        expect(result.status).toBe("available");
        expectNormalizedQuaternion(
            result.result?.finalPose.leftUpperArm,
            eulerQuaternion(MathUtils.degToRad(5), 0, MathUtils.degToRad(-75)),
        );
        expectNormalizedQuaternion(
            result.result?.finalPose.leftLowerArm,
            eulerQuaternion(0, MathUtils.degToRad(-15), MathUtils.degToRad(5)),
        );
        expectNormalizedQuaternion(
            result.result?.finalPose.rightUpperArm,
            eulerQuaternion(MathUtils.degToRad(5), 0, MathUtils.degToRad(75)),
        );
        expectNormalizedQuaternion(
            result.result?.finalPose.rightLowerArm,
            eulerQuaternion(0, MathUtils.degToRad(15), MathUtils.degToRad(-5)),
        );
    });

    it("有効なスナップショットから明示的な有効化なしで意味に基づく動作と指の層を追加する", () => {
        const service = new SincroVrmPoseComposerService();
        const intent = createIntent("peace");
        intent.arms.left.confidence = 0.6;
        const result = compose(service, {
            frame: createActiveFrame(),
            profile: FULL_PROFILE,
            semanticFinger: {
                mediaTimeMs: 1000,
                poseMediaTimeMs: 1000,
                intent,
                hand: createHand({ index: 0.1, middle: 0.1, ring: 0.8, little: 0.8 }),
            },
            deltaSeconds: 1 / 60,
        });

        expect(result.status).toBe("available");
        expect(result.result?.ownedBones).toContain("leftIndexProximal");
        expect(result.result?.suppressedLayers).toContainEqual({
            id: "semantic:left:peace_hold",
            kind: "semantic",
            bone: "leftUpperArm",
            reason: "semantic_conflict",
        });
        expect(result.result?.warnings).not.toContain("owned_bone_conflict:leftIndexProximal");
        expect(result.warnings).not.toContain("semantic_finger_application_intent_invalid");
    });

    it("rejects invalid intent and minimal profile before semantic finger layer creation", () => {
        const service = new SincroVrmPoseComposerService();
        const invalidIntentResult = service.compose({
            frame: createActiveFrame(),
            profile: FULL_PROFILE,
            semanticFinger: {
                mediaTimeMs: 1000,
                poseMediaTimeMs: 1000,
                intent: { schemaVersion: "sincro.motion-intent.v1", rawLandmarks: [] },
                hand: createHand(),
            },
            deltaSeconds: 1 / 60,
        });
        const minimalProfileResult = service.compose({
            frame: createActiveFrame(),
            profile: COMPLETE_PROFILE,
            semanticFinger: {
                mediaTimeMs: 1000,
                poseMediaTimeMs: 1000,
                intent: createIntent("thumbsUp"),
                hand: createHand(),
            },
            deltaSeconds: 1 / 60,
        });

        expect(invalidIntentResult.result?.ownedBones).toContain("leftIndexProximal");
        expect(invalidIntentResult.warnings).toContain(
            "semantic_finger_application_intent_invalid",
        );
        expect(minimalProfileResult.result?.ownedBones).not.toContain("leftIndexProximal");
        expect(minimalProfileResult.warnings).toContain(
            "semantic_finger_application_profile_not_full",
        );
    });

    it("keeps semantic layers and explains missing finger input without reading raw landmarks", () => {
        const service = new SincroVrmPoseComposerService();
        const intent = createIntent("thumbsUp");
        intent.arms.left.confidence = 0.6;
        const result = service.compose({
            frame: createActiveFrame(),
            profile: FULL_PROFILE,
            semanticFinger: {
                mediaTimeMs: 1000,
                poseMediaTimeMs: 1000,
                intent,
            },
            deltaSeconds: 1 / 60,
        });

        expect(result.result?.suppressedLayers).toContainEqual({
            id: "semantic:left:thumbs_up_hold",
            kind: "semantic",
            bone: "leftUpperArm",
            reason: "semantic_conflict",
        });
        expect(result.result?.ownedBones).toContain("leftIndexProximal");
        expect(result.warnings).toContain("semantic_finger_application_hand_missing");
    });

    it("does not create composer conflicts when the finger chain is reduced", () => {
        const service = new SincroVrmPoseComposerService();
        const profile = createProfile({ chains: emptyFingerChains() });
        profile.capabilities.fingerChains.left.index.proximal = true;
        const result = service.compose({
            frame: createActiveFrame(),
            profile,
            semanticFinger: {
                mediaTimeMs: 1000,
                poseMediaTimeMs: 1000,
                intent: createIntent("tracking"),
                hand: createHand({ index: 0.1, middle: 0.8, ring: 0.8, little: 0.8 }),
            },
            deltaSeconds: 1 / 60,
        });

        expect(result.result?.ownedBones).toContain("leftIndexProximal");
        expect(result.result?.ownedBones).not.toContain("leftIndexIntermediate");
        expect(
            result.result?.warnings.filter((warning) => warning.startsWith("owned_bone_conflict")),
        ).toEqual([]);
        expect(result.warnings).toContain("missing_finger_chain:left:thumb");
    });

    it("keeps missing optional bone fallback visible in the composition result", () => {
        const service = new SincroVrmPoseComposerService();
        const profile = {
            ...COMPLETE_PROFILE,
            optionalBones: {
                ...COMPLETE_PROFILE.optionalBones,
                upperChest: false,
                leftShoulder: false,
            },
            warnings: ["missing_left_shoulder"],
        };

        const result = service.compose({
            frame: createActiveFrame(),
            profile,
            deltaSeconds: 1 / 60,
        });

        expect(result.status).toBe("available");
        expect(result.warnings).toContain("missing_left_shoulder");
        expect(result.result?.suppressedLayers).toContainEqual({
            id: "production:fallback",
            kind: "fallback",
            bone: "upperChest",
            reason: "missing_optional_bone",
        });
        expect(result.result?.suppressedLayers).toContainEqual({
            id: "production:fallback",
            kind: "fallback",
            bone: "leftShoulder",
            reason: "missing_optional_bone",
        });
    });

    it("uses previous available final pose only for angular velocity clamp", () => {
        const service = new SincroVrmPoseComposerService();
        service.compose({
            frame: createActiveFrame(0),
            profile: COMPLETE_PROFILE,
            deltaSeconds: 1 / 60,
        });

        const result = service.compose({
            frame: createActiveFrame(Math.PI),
            profile: COMPLETE_PROFILE,
            deltaSeconds: 1 / 60,
        });

        expect(result.status).toBe("available");
        expect(result.result?.clampedBones).toContainEqual(
            expect.objectContaining({
                bone: "leftUpperArm",
                reason: "angular_velocity",
            }),
        );
    });

    it("does not update previous final pose on invalid input", () => {
        const service = new SincroVrmPoseComposerService();
        service.compose({
            frame: createActiveFrame(0),
            profile: COMPLETE_PROFILE,
            deltaSeconds: 1 / 60,
        });
        service.compose({
            frame: createActiveFrame(Math.PI),
            profile: COMPLETE_PROFILE,
            deltaSeconds: -1,
        });

        const result = service.compose({
            frame: createActiveFrame(Math.PI),
            profile: COMPLETE_PROFILE,
            deltaSeconds: 1 / 60,
        });

        expect(result.result?.clampedBones).toContainEqual(
            expect.objectContaining({
                bone: "leftUpperArm",
                reason: "angular_velocity",
            }),
        );
    });
});

function createActiveFrame(leftUpperArmX = 0.4): typeof NEUTRAL_POSE_FRAME {
    const frame = structuredClone(NEUTRAL_POSE_FRAME);
    frame.active = true;
    frame.confidence = 0.9;
    frame.ikMode = "feature_only";
    frame.fallbackReason = undefined;
    frame.upperBody.spine = { x: 0.02, y: 0, z: 0 };
    frame.upperBody.chest = { x: 0.04, y: 0, z: 0 };
    frame.leftArm.active = true;
    frame.leftArm.ikActive = true;
    frame.leftArm.ikWeight = 1;
    frame.leftArm.fallbackReason = undefined;
    frame.leftArm.upperArmQuaternion = eulerQuaternion(leftUpperArmX, 0, 0);
    frame.leftArm.lowerArmQuaternion = eulerQuaternion(0.2, 0, 0);
    frame.rightArm.active = true;
    frame.rightArm.ikActive = true;
    frame.rightArm.ikWeight = 1;
    frame.rightArm.fallbackReason = undefined;
    frame.rightArm.upperArmQuaternion = eulerQuaternion(0.3, 0, 0);
    frame.rightArm.lowerArmQuaternion = eulerQuaternion(0.15, 0, 0);
    return frame;
}
