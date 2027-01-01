import { describe, expect, it } from "vitest";
import {
    CHAT_SPRING_TIMING,
    computeSpeechVolumeGain,
    SPEECH_VOLUME_GAIN,
    stepCriticalSpring,
    TRANSLATE_SPRING_TIMING,
} from "../faceMorphCurve";

describe("faceMorphCurve", () => {
    it("computeSpeechVolumeGain は低音量で縮小・高音量で強調し、未指定や非有限は1を返す", () => {
        expect(computeSpeechVolumeGain(undefined)).toBe(1);
        expect(computeSpeechVolumeGain(Number.NaN)).toBe(1);
        expect(computeSpeechVolumeGain(Number.POSITIVE_INFINITY)).toBe(1);
        expect(computeSpeechVolumeGain(Number.NEGATIVE_INFINITY)).toBe(1);

        expect(computeSpeechVolumeGain(-1)).toBe(SPEECH_VOLUME_GAIN.minGain);
        expect(computeSpeechVolumeGain(0.01)).toBe(SPEECH_VOLUME_GAIN.minGain);
        expect(computeSpeechVolumeGain(0.02)).toBe(SPEECH_VOLUME_GAIN.minGain);
        expect(computeSpeechVolumeGain(0.25)).toBe(SPEECH_VOLUME_GAIN.maxGain);
        expect(computeSpeechVolumeGain(10)).toBe(SPEECH_VOLUME_GAIN.maxGain);

        const quiet = computeSpeechVolumeGain(0.05);
        const normal = computeSpeechVolumeGain(0.14);
        const loud = computeSpeechVolumeGain(0.22);
        expect(quiet).toBeLessThan(normal);
        expect(normal).toBeLessThan(loud);
    });

    it("chat と translate のスプリングは開く側が閉じる側より速く収束する", () => {
        for (const timing of [CHAT_SPRING_TIMING, TRANSLATE_SPRING_TIMING]) {
            expect(timing.openSmoothTimeMs).toBeLessThan(timing.closeSmoothTimeMs);
            const openStep = stepCriticalSpring({ weight: 0, velocity: 0 }, 1, 32, timing);
            const closeStep = stepCriticalSpring({ weight: 1, velocity: 0 }, 0, 32, timing);
            const openDistance = openStep.weight;
            const closeDistance = 1 - closeStep.weight;
            expect(openDistance).toBeGreaterThan(closeDistance);
        }
    });

    it("stepCriticalSpring は dtMs <= 0 で状態を維持し、目標0で微小値を0へ丸める", () => {
        const held = stepCriticalSpring(
            { weight: 0.4, velocity: 0.01 },
            0.9,
            0,
            CHAT_SPRING_TIMING,
        );
        expect(held).toEqual({ weight: 0.4, velocity: 0.01 });

        const settled = stepCriticalSpring(
            { weight: 0.5, velocity: 0 },
            0,
            1000,
            TRANSLATE_SPRING_TIMING,
        );
        expect(settled).toEqual({ weight: 0, velocity: 0 });
    });
});
