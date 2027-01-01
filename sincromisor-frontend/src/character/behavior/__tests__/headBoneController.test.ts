import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { Object3D, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { createDefaultFaceMotionSnapshot } from "../../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import type { SincroFaceRetargetFrame } from "../../retargeting/sincroFaceRetargeter";
import type { VRMCamera } from "../../scene/vrmCamera";
import {
    buildCharacterBehaviorSnapshot,
    createDefaultBehaviorAiSpeechSnapshot,
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorPoseMotionSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "../characterBehaviorSnapshots";
import { buildCharacterMotionPolicy } from "../characterBehaviorStateDerivation";
import type { CharacterBehaviorSnapshot } from "../characterBehaviorTypes";
import { HeadBoneController } from "../headBoneController";
import {
    evaluateSpeechBeat,
    HEAD_MOTION_CONFIG,
    selectSpeechBeatDirection,
} from "../headBoneMotion";

vi.mock("../../../features/gaze/characterGaze/characterGaze", () => ({
    CharacterGaze: {
        getManager: () => ({
            modelIsLoaded: () => false,
        }),
    },
}));

function createRig(boneNames: VRMHumanBoneName[]) {
    const bones = new Map<VRMHumanBoneName, Object3D>();
    for (const name of boneNames) {
        bones.set(name, new Object3D());
    }
    const vrm = {
        humanoid: {
            getNormalizedBoneNode: (name: VRMHumanBoneName) => bones.get(name) ?? null,
        },
    } as unknown as VRM; // reason: 単体テストで頭部・首ボーン取得だけを満たす最小 VRM モックを使う。
    return { vrm, bones };
}

function createMockCamera(target: Vector3): VRMCamera {
    return {
        headTargetPosition: target,
        camera: { position: target.clone() },
    } as unknown as VRMCamera; // reason: 単体テストでカメラ参照座標だけを満たす最小 VRMCamera モックを使う。
}

function createSnapshot(
    nowMs: number,
    overrides?: {
        talkMode?: CharacterBehaviorSnapshot["talkMode"];
        gazeTrackingEnabled?: boolean;
        gazeDetected?: boolean;
        targetX?: number;
        targetY?: number;
        faceTrackingEnabled?: boolean;
        aiSpeaking?: boolean;
        beatId?: number;
        beatIntensity?: number;
        beatKind?: CharacterBehaviorSnapshot["aiSpeech"]["beatKind"];
    },
): CharacterBehaviorSnapshot {
    const talkMode = overrides?.talkMode ?? "chat";
    const gaze = createDefaultBehaviorGazeSnapshot();
    const faceMotion = createDefaultFaceMotionSnapshot();
    const poseMotion = createDefaultBehaviorPoseMotionSnapshot();
    const aiSpeech = createDefaultBehaviorAiSpeechSnapshot();
    return buildCharacterBehaviorSnapshot({
        talkMode,
        motionPolicy: buildCharacterMotionPolicy({
            talkMode,
            talkModeChangedAtMs: 0,
            poseMotion,
            nowMs,
        }),
        state: overrides?.aiSpeaking ? "ai_speaking" : "attending",
        previousState: "idle",
        stateChangedAtMs: 0,
        nowMs,
        vad: createDefaultBehaviorVadSnapshot(),
        gaze: {
            ...gaze,
            trackingEnabled: overrides?.gazeTrackingEnabled ?? true,
            detected: overrides?.gazeDetected ?? true,
            targetX: overrides?.targetX ?? 0.5,
            targetY: overrides?.targetY ?? 0.5,
        },
        faceMotion: {
            ...faceMotion,
            trackingEnabled: overrides?.faceTrackingEnabled ?? false,
        },
        poseMotion,
        aiSpeech: {
            ...aiSpeech,
            isSpeaking: overrides?.aiSpeaking ?? false,
            beatId: overrides?.beatId ?? 0,
            beatIntensity: overrides?.beatIntensity ?? 0,
            beatKind: overrides?.beatKind,
        },
    });
}

describe("headBoneMotion", () => {
    it("AI 発話ビートは速く立ち上がり緩やかに戻る非対称カーブを持つ", () => {
        expect(evaluateSpeechBeat(0)).toBe(0);
        expect(evaluateSpeechBeat(1)).toBe(0);
        const peak = evaluateSpeechBeat(HEAD_MOTION_CONFIG.speechBeatAttackRatio);
        expect(peak).toBeCloseTo(1, 5);
        expect(HEAD_MOTION_CONFIG.speechBeatAttackRatio).toBeLessThan(0.5);
        expect(evaluateSpeechBeat(0.5)).toBeGreaterThan(0.35);
        expect(evaluateSpeechBeat(0.8)).toBeLessThan(0.2);
    });

    it("発話ビート方向は毎回機械的に反転せず、乱数に応じて同方向維持も起こる", () => {
        expect(selectSpeechBeatDirection(1, "cadence", () => 0.1)).toBe(-1);
        expect(selectSpeechBeatDirection(1, "cadence", () => 0.9)).toBe(1);
        expect(selectSpeechBeatDirection(1, "speech_start", () => 0.2)).toBe(-1);
        expect(selectSpeechBeatDirection(1, "speech_start", () => 0.8)).toBe(1);
    });
});

describe("HeadBoneController", () => {
    it("chat モードで head と neck が両方ある場合、角度を分配し head が neck より先に追従する", () => {
        const { vrm, bones } = createRig(["neck", "head"]);
        const neck = bones.get("neck");
        const head = bones.get("head");
        const controller = new HeadBoneController(vrm, createMockCamera(new Vector3(0, 0, 2)));

        controller.update(createSnapshot(0, { targetX: 0.5, targetY: 0.5 }));
        controller.update(createSnapshot(100, { targetX: 0.75, targetY: 0.5 }));

        const headYaw = head?.rotation.y ?? 0;
        const neckYaw = neck?.rotation.y ?? 0;
        expect(headYaw).not.toBe(0);
        expect(neckYaw).not.toBe(0);
        // 正規化進捗: head / headShare > neck / neckShare
        expect(Math.abs(headYaw) / HEAD_MOTION_CONFIG.headShareRatio).toBeGreaterThan(
            Math.abs(neckYaw) / HEAD_MOTION_CONFIG.neckShareRatio,
        );

        // 十分時間が経てば分配比通りに収束する
        for (let i = 1; i <= 40; i += 1) {
            controller.update(createSnapshot(100 + i * 50, { targetX: 0.75, targetY: 0.5 }));
        }
        const expectedTotalYaw = -0.25 * HEAD_MOTION_CONFIG.gazeYawGainRad;
        expect((head?.rotation.y ?? 0) + (neck?.rotation.y ?? 0)).toBeCloseTo(expectedTotalYaw, 3);
        expect((head?.rotation.y ?? 0) / expectedTotalYaw).toBeCloseTo(
            HEAD_MOTION_CONFIG.headShareRatio,
            2,
        );
    });

    it("head または neck が欠損したモデルでは存在するボーンへフォールバックする", () => {
        for (const boneName of ["neck", "head", "upperChest"] as const) {
            const { vrm, bones } = createRig([boneName]);
            const node = bones.get(boneName);
            const controller = new HeadBoneController(vrm, createMockCamera(new Vector3(0, 0, 2)));

            controller.update(createSnapshot(0, { targetX: 0.5 }));
            for (let i = 1; i <= 40; i += 1) {
                controller.update(createSnapshot(i * 50, { targetX: 0.75 }));
            }
            const expectedYaw = -0.25 * HEAD_MOTION_CONFIG.gazeYawGainRad;
            expect(node?.rotation.y).toBeCloseTo(expectedYaw, 3);
        }
    });

    it("カメラ未追跡時は直接代入せず deltaMs ベースのフレームレート独立な一次遅れで追従する", () => {
        const target = new Vector3(1, 0, 2);
        const rig60 = createRig(["neck", "head"]);
        const ctrl60 = new HeadBoneController(rig60.vrm, createMockCamera(target));
        const rig15 = createRig(["neck", "head"]);
        const ctrl15 = new HeadBoneController(rig15.vrm, createMockCamera(target));

        const initialSnap = (t: number) => createSnapshot(t, { gazeTrackingEnabled: false });
        ctrl60.update(initialSnap(0));
        ctrl15.update(initialSnap(0));

        // 1フレーム目でターゲット角度 atan2(1, 2) = 0.4636rad へ直接代入されないこと
        const rawTargetYaw = Math.atan2(1, 2);
        const firstTotalYaw =
            (rig60.bones.get("head")?.rotation.y ?? 0) + (rig60.bones.get("neck")?.rotation.y ?? 0);
        expect(firstTotalYaw).toBeGreaterThan(0);
        expect(firstTotalYaw).toBeLessThan(rawTargetYaw * 0.25);

        // 60fps×4回（66.7ms）と 15fps×1回（66.7ms）でほぼ同じ角度になること
        for (let i = 1; i <= 4; i += 1) {
            ctrl60.update(initialSnap(i * (200 / 12)));
        }
        ctrl15.update(initialSnap(200 / 3));

        expect(rig60.bones.get("head")?.rotation.y).toBeCloseTo(
            rig15.bones.get("head")?.rotation.y ?? 0,
            4,
        );
        expect(rig60.bones.get("neck")?.rotation.y).toBeCloseTo(
            rig15.bones.get("neck")?.rotation.y ?? 0,
            4,
        );
    });

    it("sincro 顔リターゲット時は直接所有権を維持し、resetClock で休止明けの発話ビートを解除する", () => {
        const { vrm, bones } = createRig(["upperChest", "neck", "head"]);
        const controller = new HeadBoneController(vrm, createMockCamera(new Vector3(0, 0, 2)), {
            random: () => 0.9,
        });
        const sincroFace: SincroFaceRetargetFrame = {
            active: true,
            confidence: 1,
            head: {
                upperChest: { x: 0.01, y: 0.02, z: 0.03 },
                neck: { x: 0.04, y: 0.05, z: 0.06 },
                head: { x: 0.07, y: 0.08, z: 0.09 },
            },
            expressions: {
                lookLeft: 0,
                lookRight: 0,
                lookUp: 0,
                lookDown: 0,
                blink: 0,
                blinkLeft: 0,
                blinkRight: 0,
                happy: 0,
                aa: 0,
                ih: 0,
                ou: 0,
                ee: 0,
                oh: 0,
            },
        };

        controller.update(
            createSnapshot(100, { talkMode: "sincro", faceTrackingEnabled: true }),
            sincroFace,
        );
        expect(bones.get("upperChest")?.rotation.x).toBeCloseTo(0.01, 5);
        expect(bones.get("neck")?.rotation.y).toBeCloseTo(0.05, 5);
        expect(bones.get("head")?.rotation.z).toBeCloseTo(0.09, 5);

        // 発話ビート開始後に resetClock するとビートが解除され、再表示時に跳ねない
        controller.update(
            createSnapshot(200, {
                aiSpeaking: true,
                beatId: 1,
                beatIntensity: 1,
                beatKind: "speech_start",
            }),
        );
        controller.resetClock();
        controller.update(createSnapshot(5000, { aiSpeaking: false, beatId: 1 }));
        expect(Math.abs(bones.get("head")?.rotation.y ?? 0)).toBeLessThan(0.01);
    });

    it("非有限の nowMs や視線座標が入力されても回転状態が NaN に汚染されない", () => {
        const { vrm, bones } = createRig(["neck", "head"]);
        const controller = new HeadBoneController(vrm, createMockCamera(new Vector3(0, 0, 2)));
        controller.update(createSnapshot(100, { gazeDetected: true, targetX: 0.2, targetY: 0.4 }));
        controller.update(
            createSnapshot(Number.NaN, {
                gazeDetected: true,
                targetX: Number.NaN,
                targetY: Number.POSITIVE_INFINITY,
            }),
        );
        controller.update(createSnapshot(150, { gazeDetected: true, targetX: 0.2, targetY: 0.4 }));

        for (const name of ["neck", "head"] as const) {
            const rot = bones.get(name)?.rotation;
            expect(Number.isFinite(rot?.x)).toBe(true);
            expect(Number.isFinite(rot?.y)).toBe(true);
            expect(Number.isFinite(rot?.z)).toBe(true);
        }
    });
});
