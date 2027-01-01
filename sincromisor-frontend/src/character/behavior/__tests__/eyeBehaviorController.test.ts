import { type VRM, VRMExpression, VRMExpressionManager } from "@pixiv/three-vrm";
import { Object3D } from "three";
import { describe, expect, it } from "vitest";
import { createDefaultFaceMotionSnapshot } from "../../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import type { SincroFaceRetargetFrame } from "../../retargeting/sincroFaceRetargeter";
import { DEFAULT_CHARACTER_MOTION_TUNING } from "../../vrmCharacter/characterMotionConfig";
import {
    buildCharacterBehaviorSnapshot,
    createDefaultBehaviorAiSpeechSnapshot,
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorPoseMotionSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "../characterBehaviorSnapshots";
import { buildCharacterMotionPolicy } from "../characterBehaviorStateDerivation";
import type { CharacterBehaviorSnapshot } from "../characterBehaviorTypes";
import { EyeBehaviorController } from "../eyeBehaviorController";
import { createEyeTargetRuntimeState, updateEyeTarget } from "../eyeBehaviorTarget";
import { EYE_BEHAVIOR_CONFIG } from "../eyeBehaviorValues";

function createMockVrm(): VRM {
    const leftEye = new Object3D();
    const rightEye = new Object3D();
    return {
        humanoid: {
            getNormalizedBoneNode: (name: string) => {
                if (name === "leftEye") return leftEye;
                if (name === "rightEye") return rightEye;
                return null;
            },
        },
    } as unknown as VRM; // reason: 単体テストで眼球ボーン取得だけを満たす最小 VRM モックを使う。
}

function createExpressionManager() {
    const manager = new VRMExpressionManager();
    for (const preset of ["lookLeft", "lookRight", "lookUp", "lookDown", "blink"] as const) {
        manager.registerExpression(new VRMExpression(preset));
    }
    return manager;
}

function createSnapshot(
    nowMs: number,
    overrides?: {
        talkMode?: CharacterBehaviorSnapshot["talkMode"];
        state?: CharacterBehaviorSnapshot["state"];
        stateChangedAtMs?: number;
        lastSpeechEndedAtMs?: number;
        gazeDetected?: boolean;
        targetX?: number;
        targetY?: number;
        faceTrackingEnabled?: boolean;
    },
): CharacterBehaviorSnapshot {
    const talkMode = overrides?.talkMode ?? "chat";
    const gaze = createDefaultBehaviorGazeSnapshot();
    const vad = createDefaultBehaviorVadSnapshot();
    const faceMotion = createDefaultFaceMotionSnapshot();
    const poseMotion = createDefaultBehaviorPoseMotionSnapshot();
    return buildCharacterBehaviorSnapshot({
        talkMode,
        motionPolicy: buildCharacterMotionPolicy({
            talkMode,
            talkModeChangedAtMs: 0,
            poseMotion,
            nowMs,
        }),
        state: overrides?.state ?? "attending",
        previousState: "idle",
        stateChangedAtMs: overrides?.stateChangedAtMs ?? 0,
        nowMs,
        vad: {
            ...vad,
            lastSpeechEndedAtMs: overrides?.lastSpeechEndedAtMs,
        },
        gaze: {
            ...gaze,
            trackingEnabled: true,
            detected: overrides?.gazeDetected ?? true,
            targetX: overrides?.targetX ?? 0.5,
            targetY: overrides?.targetY ?? 0.5,
        },
        faceMotion: {
            ...faceMotion,
            trackingEnabled: overrides?.faceTrackingEnabled ?? false,
        },
        poseMotion,
        aiSpeech: createDefaultBehaviorAiSpeechSnapshot(),
    });
}

describe("EyeBehaviorController", () => {
    it("眼球は高速な時定数（50ms）でサッカード応答し、大きな視線移動でまばたきを誘発する", () => {
        const manager = createExpressionManager();
        const controller = new EyeBehaviorController(createMockVrm(), manager, {
            nowMs: 0,
            random: () => 0.1,
        });

        // 初期位置 0.5 を確立
        controller.update(createSnapshot(16, { targetX: 0.5, targetY: 0.5 }));
        // 目標が 0.65 へ大きくジャンプ（差分 0.15 >= しきい値 0.045）
        controller.update(createSnapshot(66, { targetX: 0.65, targetY: 0.5 }));

        // 50ms 経過で時定数 50ms の約 63% に達する（旧 95ms の約 41% より明らかに速い）
        const expectedRight =
            0.15 *
            DEFAULT_CHARACTER_MOTION_TUNING.eyeTrackingScale *
            (1 - Math.exp(-50 / EYE_BEHAVIOR_CONFIG.smoothingTimeConstantMs)) *
            EYE_BEHAVIOR_CONFIG.expressionHorizontalScale;
        expect(manager.getValue("lookRight")).toBeCloseTo(expectedRight, 4);

        // 誘発されたまばたきが次フレームで閉じる
        controller.update(createSnapshot(126, { targetX: 0.65, targetY: 0.5 }));
        expect(manager.getValue("blink")).toBe(1);
    });

    it("思考時の視線外しは同一区間内で安定し、次の思考区間ごとに異なる方向へ切り替わる", () => {
        const state = createEyeTargetRuntimeState(100_000, () => 0.25);

        // 第1思考区間（初回は既定の左上）
        const ep1First = updateEyeTarget({
            snapshot: createSnapshot(2000, { state: "thinking", lastSpeechEndedAtMs: 1000 }),
            nowMs: 2000,
            state,
        });
        const ep1Second = updateEyeTarget({
            snapshot: createSnapshot(2500, { state: "thinking", lastSpeechEndedAtMs: 1000 }),
            nowMs: 2500,
            state,
        });
        expect(ep1First).toEqual({
            x: 0.5 + EYE_BEHAVIOR_CONFIG.thinkingAversionOffsetX,
            y: 0.5 + EYE_BEHAVIOR_CONFIG.thinkingAversionOffsetY,
        });
        expect(ep1Second).toEqual(ep1First);

        // 思考終了で正面へ戻る
        const released = updateEyeTarget({
            snapshot: createSnapshot(3000, { state: "ai_speaking", lastSpeechEndedAtMs: 1000 }),
            nowMs: 3000,
            state,
        });
        expect(released.x).toBe(0.5);

        // 第2思考区間では直前と異なる方向を選ぶ
        const ep2 = updateEyeTarget({
            snapshot: createSnapshot(6000, { state: "thinking", lastSpeechEndedAtMs: 5000 }),
            nowMs: 6000,
            state,
        });
        expect(ep2.x === ep1First.x && ep2.y === ep1First.y).toBe(false);
    });

    it("sincro 顔リターゲット中は直接制御の所有権を保ち、chat 側サッカード補間を行わない", () => {
        const manager = createExpressionManager();
        const controller = new EyeBehaviorController(createMockVrm(), manager, {
            nowMs: 0,
            random: () => 0.0,
        });
        const sincroFace: SincroFaceRetargetFrame = {
            active: true,
            confidence: 1,
            head: {
                upperChest: { x: 0, y: 0, z: 0 },
                neck: { x: 0, y: 0, z: 0 },
                head: { x: 0, y: 0, z: 0 },
            },
            expressions: {
                lookLeft: 0.72,
                lookRight: 0,
                lookUp: 0.14,
                lookDown: 0,
                blink: 0.6,
                blinkLeft: 0.6,
                blinkRight: 0.6,
                happy: 0,
                aa: 0,
                ih: 0,
                ou: 0,
                ee: 0,
                oh: 0,
            },
        };

        controller.update(
            createSnapshot(100, {
                talkMode: "sincro",
                faceTrackingEnabled: true,
                targetX: 0.66,
            }),
            sincroFace,
        );
        expect(manager.getValue("lookLeft")).toBeCloseTo(0.72, 4);
        expect(manager.getValue("lookUp")).toBeCloseTo(0.14, 4);
        expect(manager.getValue("blink")).toBeCloseTo(0.6, 4);
    });

    it("resetClock 後は長い休止明けでも deltaMs を抑え、途中のまばたきを引きずらない", () => {
        const manager = createExpressionManager();
        const controller = new EyeBehaviorController(createMockVrm(), manager, {
            nowMs: 0,
            random: () => 0.99,
        });

        controller.update(createSnapshot(16, { targetX: 0.5 }));
        controller.resetClock();
        // 休止明けの大きな時刻ジャンプでも 1 フレームで目標へ飛び切らない
        controller.update(createSnapshot(20_000, { targetX: 0.65 }));
        expect(manager.getValue("lookRight")).toBeLessThan(0.2);
    });
});
