import { describe, expect, it } from "vitest";
import type { SincroFaceMotionSnapshot } from "../../../features/gaze/faceTracking/sincroFaceMotionSnapshot";
import {
    evaluateSmileHysteresis,
    retargetSincroFaceExpressions,
} from "../sincroFaceExpressionRetargeter";
import { DEFAULT_SINCRO_FACE_RETARGET_CONFIG, SincroFaceRetargeter } from "../sincroFaceRetargeter";

function createFaceSnapshot(
    blendshapes: Record<string, number>,
    overrides?: Partial<SincroFaceMotionSnapshot>,
): SincroFaceMotionSnapshot {
    return {
        trackingEnabled: true,
        detected: true,
        confidence: 0.9,
        headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        blendshapes,
        source: "full-frame",
        warnings: [],
        inferenceTimeMs: 8,
        inferenceFps: 30,
        lastUpdatedAtMs: 0,
        ...overrides,
    };
}

describe("evaluateSmileHysteresis", () => {
    const config = DEFAULT_SINCRO_FACE_RETARGET_CONFIG.smileHysteresis;

    it("ON閾値を超えたらONになり、中間値で維持し、OFF閾値未満でOFFになり、中間値では再ONしない", () => {
        // 初期状態（OFF）で ON閾値以下なら OFF のまま。
        const atOn = evaluateSmileHysteresis(config.onThreshold, config, false);
        expect(atOn.active).toBe(false);
        expect(atOn.happy).toBe(0);

        // ON閾値を超えると ON になり、happy が控えめに立ち上がる。
        const aboveOn = evaluateSmileHysteresis(0.36, config, false);
        expect(aboveOn.active).toBe(true);
        expect(aboveOn.happy).toBeGreaterThan(0);
        expect(aboveOn.happy).toBeLessThanOrEqual(config.maxIntensity);

        // 中間値（offThreshold..onThreshold）では ON を維持する。
        const midWhileOn = evaluateSmileHysteresis(0.28, config, true);
        expect(midWhileOn.active).toBe(true);
        expect(midWhileOn.happy).toBeGreaterThan(0);

        // OFF閾値ちょうどではまだ維持し、境界の段差が 0 に収まる。
        const atOff = evaluateSmileHysteresis(config.offThreshold, config, true);
        expect(atOff.active).toBe(true);
        expect(atOff.happy).toBe(0);

        // OFF閾値を下回ると OFF になる。
        const belowOff = evaluateSmileHysteresis(0.2, config, true);
        expect(belowOff.active).toBe(false);
        expect(belowOff.happy).toBe(0);

        // OFF のまま中間値へ戻っても再 ON しない。
        const midWhileOff = evaluateSmileHysteresis(0.28, config, false);
        expect(midWhileOff.active).toBe(false);
        expect(midWhileOff.happy).toBe(0);
    });

    it("最大笑顔入力で maxIntensity にクランプされる", () => {
        const result = evaluateSmileHysteresis(1.5, config, true);
        expect(result.active).toBe(true);
        expect(result.happy).toBeCloseTo(config.maxIntensity, 6);
    });
});

describe("SincroFaceRetargeter", () => {
    it("境界付近の笑顔揺らぎで happy が細かくオン・オフ反転しない", () => {
        const retargeter = new SincroFaceRetargeter();
        // まず ON閾値超えで笑顔を確立する。
        const onFrame = retargeter.retarget(
            createFaceSnapshot({ mouthSmileLeft: 0.7, mouthSmileRight: 0.7 }),
            0,
        );
        expect(onFrame.expressions.happy).toBeGreaterThan(0);

        // 中間値（0.28 ↔ 0.31）を往復しても ON のまま滑らかに維持される。
        const samples = [0.28, 0.31, 0.26, 0.3, 0.27];
        for (let i = 0; i < samples.length; i += 1) {
            const value = samples[i];
            const frame = retargeter.retarget(
                createFaceSnapshot({ mouthSmileLeft: value, mouthSmileRight: value }),
                (i + 1) * 33,
            );
            expect(frame.expressions.happy).toBeGreaterThan(0);
        }

        // OFF閾値未満へ落としたあと、十分時間が経てば 0 に収束する。
        let lastHappy = 1;
        for (let i = 0; i < 30; i += 1) {
            const frame = retargeter.retarget(
                createFaceSnapshot({ mouthSmileLeft: 0.1, mouthSmileRight: 0.1 }),
                300 + i * 33,
            );
            lastHappy = frame.expressions.happy;
        }
        expect(lastHappy).toBeLessThan(0.01);

        // OFF 状態で中間値（0.30）に戻しても目標 happy は 0 のままで急上昇しない。
        const afterMid = retargeter.retarget(
            createFaceSnapshot({ mouthSmileLeft: 0.3, mouthSmileRight: 0.3 }),
            1400,
        );
        expect(afterMid.expressions.happy).toBeLessThan(0.01);
    });

    it("トラッキングロスト時に happy が即 0 にならず滑らかに復帰し、reset で即初期化される", () => {
        const retargeter = new SincroFaceRetargeter();
        for (let i = 0; i < 15; i += 1) {
            retargeter.retarget(
                createFaceSnapshot({ mouthSmileLeft: 0.85, mouthSmileRight: 0.85 }),
                i * 33,
            );
        }
        const beforeLost = retargeter.retarget(
            createFaceSnapshot({ mouthSmileLeft: 0.85, mouthSmileRight: 0.85 }),
            500,
        );
        expect(beforeLost.expressions.happy).toBeGreaterThan(0.4);

        const firstLost = retargeter.retarget(
            createFaceSnapshot({}, { detected: false, confidence: 0 }),
            533,
        );
        expect(firstLost.active).toBe(false);
        expect(firstLost.expressions.happy).toBeGreaterThan(0);
        expect(firstLost.expressions.happy).toBeLessThan(beforeLost.expressions.happy);

        let settled = firstLost.expressions.happy;
        for (let i = 1; i <= 25; i += 1) {
            settled = retargeter.retarget(
                createFaceSnapshot({}, { detected: false, confidence: 0 }),
                533 + i * 33,
            ).expressions.happy;
        }
        expect(settled).toBeLessThan(0.01);

        // reset() 後はヒステリシス状態もリセットされ、中間値だけでは反応しない。
        retargeter.reset();
        const afterReset = retargeter.retarget(
            createFaceSnapshot({ mouthSmileLeft: 0.3, mouthSmileRight: 0.3 }),
            2000,
        );
        expect(afterReset.expressions.happy).toBe(0);
    });

    it("既存の 2 引数呼び出し互換を維持しつつ happy フィールドを返す", () => {
        const expressions = retargetSincroFaceExpressions({ jawOpen: 0.8 });
        expect(expressions.aa).toBeGreaterThan(0);
        expect(expressions.happy).toBe(0);
    });
});
