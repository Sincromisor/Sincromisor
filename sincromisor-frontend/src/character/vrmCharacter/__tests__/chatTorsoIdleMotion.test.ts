import { describe, expect, it } from "vitest";
import { CHARACTER_IDLE_MOTION_CONFIG } from "../characterMotionConfig";
import {
    chatTorsoOffsets,
    computeChatHipsBounceY,
    sampleOrganicBreathState,
} from "../chatTorsoIdleMotion";

describe("chatTorsoIdleMotion", () => {
    it("spine → chest → upperChest → 肩へ位相差を付けて呼吸・揺れを伝播させる", () => {
        const equalDist = { spine: 1 / 3, chest: 1 / 3, upperChest: 1 / 3 };
        const t = 1.1;
        const offsets = chatTorsoOffsets(t, 1, equalDist);

        expect(offsets.spine.x).not.toBeCloseTo(offsets.chest.x, 5);
        expect(offsets.chest.x).not.toBeCloseTo(offsets.upperChest.x, 5);

        const breath = CHARACTER_IDLE_MOTION_CONFIG.breath;
        const shoulderDelayed = sampleOrganicBreathState(t - breath.shoulderPhaseDelaySeconds);
        const expectedLeftShoulderZ =
            -shoulderDelayed.breathWave * breath.shoulderLiftRad +
            shoulderDelayed.secondaryWave * breath.shoulderRollRad;
        expect(offsets.leftShoulder.z).toBeCloseTo(expectedLeftShoulderZ, 10);
    });

    it("呼吸周期の整数倍でもノイズで揺らぎ、sideWave 由来の yaw/roll が非ゼロで変化する", () => {
        const dist = { spine: 0.25, chest: 0.4, upperChest: 0.35 };
        const period = CHARACTER_IDLE_MOTION_CONFIG.breath.periodSeconds;
        const first = chatTorsoOffsets(1.0, 1, dist);
        const second = chatTorsoOffsets(1.0 + period, 1, dist);
        const third = chatTorsoOffsets(1.0 + period * 2, 1, dist);

        expect(first.chest.x).not.toBeCloseTo(second.chest.x, 5);
        expect(second.chest.x).not.toBeCloseTo(third.chest.x, 5);

        const yaws = [0.5, 2.3, 4.9, 7.6].map((t) => chatTorsoOffsets(t, 1, dist).spine.y);
        expect(yaws.some((yaw) => Math.abs(yaw) > 0)).toBe(true);
        expect(new Set(yaws.map((yaw) => yaw.toFixed(6))).size).toBe(yaws.length);
    });

    it("欠損ボーンフォールバック（配分 0）と motionScale=0 を守る", () => {
        const noUpperChest = { spine: 0.35, chest: 0.65, upperChest: 0 };
        const offsets = chatTorsoOffsets(1.2, 1, noUpperChest);
        expect(offsets.upperChest).toEqual({ x: 0, y: 0, z: 0 });
        expect(offsets.chest.x).not.toBe(0);

        const zero = chatTorsoOffsets(1.2, 0, noUpperChest, { listening: 1, nod: 1, yaw: 0.2 });
        expect(zero.spine).toEqual({ x: 0, y: 0, z: 0 });
        expect(zero.chest).toEqual({ x: 0, y: 0, z: 0 });
        expect(zero.upperChest).toEqual({ x: 0, y: 0, z: 0 });
        expect(zero.leftShoulder).toEqual({ x: 0, y: 0, z: 0 });
        expect(zero.rightShoulder).toEqual({ x: 0, y: 0, z: 0 });
    });

    it("hips Y マイクロバウンスが呼吸・うなずきに連動し、安全上限内に収まる", () => {
        expect(computeChatHipsBounceY(1.0, 0, 1)).toBe(0);
        const maxOffset = CHARACTER_IDLE_MOTION_CONFIG.hips.maxBounceOffsetMeters;
        const inhaleY = computeChatHipsBounceY(1.0, 1, 0);
        const exhaleY = computeChatHipsBounceY(3.1, 1, 0);
        expect(inhaleY).toBeGreaterThan(exhaleY);

        const nodY = computeChatHipsBounceY(1.0, 1, 1);
        expect(nodY).toBeLessThan(inhaleY);
        expect(Math.abs(computeChatHipsBounceY(1.0, 10, 10))).toBeLessThanOrEqual(maxOffset);
    });
});
