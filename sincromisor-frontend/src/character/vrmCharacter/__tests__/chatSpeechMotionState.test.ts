import { describe, expect, it } from "vitest";
import { CHARACTER_IDLE_MOTION_CONFIG } from "../characterMotionConfig";
import {
    type ChatAiSpeechInput,
    ChatSpeechMotionState,
    evaluateSpeechBeatEnvelope,
} from "../chatSpeechMotionState";

function speakingInput(overrides: Partial<ChatAiSpeechInput> = {}): ChatAiSpeechInput {
    return {
        isSpeaking: true,
        expressionCode: 4,
        beatId: 1,
        beatKind: "speech_start",
        beatIntensity: 1,
        allowAiSpeechGesture: true,
        ...overrides,
    };
}

describe("evaluateSpeechBeatEnvelope", () => {
    it("開始直後に負の予備動作を挟み、素早く頂点へ達した後に余韻付きで戻る", () => {
        const config = CHARACTER_IDLE_MOTION_CONFIG.arms;
        expect(evaluateSpeechBeatEnvelope(0)).toBe(0);
        expect(evaluateSpeechBeatEnvelope(1)).toBe(0);
        expect(evaluateSpeechBeatEnvelope(-0.1)).toBe(0);
        expect(evaluateSpeechBeatEnvelope(1.2)).toBe(0);
        expect(evaluateSpeechBeatEnvelope(Number.NaN)).toBe(0);

        const anticipation = evaluateSpeechBeatEnvelope(config.speechAnticipationEndPhase * 0.5);
        expect(anticipation).toBeLessThan(0);

        const peak = evaluateSpeechBeatEnvelope(config.speechPeakPhase);
        expect(peak).toBeCloseTo(1, 5);

        // ピークから同じ位相距離でも、戻り側の方が緩やかに減衰して余韻が残る。
        const beforePeak = evaluateSpeechBeatEnvelope(config.speechPeakPhase - 0.12);
        const afterPeak = evaluateSpeechBeatEnvelope(config.speechPeakPhase + 0.12);
        expect(afterPeak).toBeGreaterThan(beforePeak);
    });
});

describe("ChatSpeechMotionState", () => {
    it("上腕 → 前腕 → 手首の順でピーク時刻が遅延し、上腕終了後も前腕・手首に余韻が残る", () => {
        const samples = collectBeatSamples(
            speakingInput({ beatId: 7, beatIntensity: 1, beatKind: "cadence" }),
        );
        const upperPeak = findPeakTime(samples, "upperArm");
        const lowerPeak = findPeakTime(samples, "lowerArm");
        const handPeak = findPeakTime(samples, "hand");

        expect(upperPeak).toBeGreaterThan(0);
        expect(lowerPeak).toBeGreaterThan(upperPeak);
        expect(handPeak).toBeGreaterThan(lowerPeak);

        // 上腕の持続時間（0.62s）直後は上腕が0に戻っている一方、前腕・手首は余韻が残る。
        const afterUpperEnd = samples[63];
        expect(Math.abs(afterUpperEnd?.upperArm ?? 1)).toBeLessThan(1e-6);
        expect(afterUpperEnd?.lowerArm ?? 0).toBeGreaterThan(0.01);
        expect(afterUpperEnd?.hand ?? 0).toBeGreaterThan(afterUpperEnd?.lowerArm ?? 0);
    });

    it("aiSpeaking ブレンドがアタック（0.24s）で素早く上がりリリース（0.82s）で緩やかに下がる", () => {
        const state = new ChatSpeechMotionState();
        const afterAttack = state.update(speakingInput({ beatId: 0 }), 0.24).aiSpeaking;
        expect(afterAttack).toBeCloseTo(1 - Math.exp(-1), 4);

        const afterRelease = state.update(
            speakingInput({ isSpeaking: false, beatId: 0 }),
            0.24,
        ).aiSpeaking;
        expect(afterRelease).toBeGreaterThan(afterAttack * 0.7);
        expect(afterRelease).toBeLessThan(afterAttack);
    });

    it("allowAiSpeechGesture が false ならジェスチャーを即座に抑止し、連続ビートで左右に自然な変化を出す", () => {
        const state = new ChatSpeechMotionState();
        const sides = new Set<number>();
        let sameSideRun = 1;
        let previousSide: number | undefined;
        let maxRun = 1;

        for (let beatId = 1; beatId <= 16; beatId += 1) {
            const sample = state.update(speakingInput({ beatId, beatKind: "cadence" }), 0.2);
            sides.add(sample.aiSpeechBeatDirection);
            if (previousSide === sample.aiSpeechBeatDirection) {
                sameSideRun += 1;
                maxRun = Math.max(maxRun, sameSideRun);
            } else {
                sameSideRun = 1;
            }
            previousSide = sample.aiSpeechBeatDirection;
        }
        expect(sides.size).toBe(2);
        expect(maxRun).toBeLessThanOrEqual(2);

        const suppressed = state.update(
            speakingInput({ allowAiSpeechGesture: false, beatId: 99 }),
            0.016,
        );
        expect(suppressed.aiGesture).toBe(0);
        expect(suppressed.leftArmGesture).toEqual({ upperArm: 0, lowerArm: 0, hand: 0 });
        expect(suppressed.rightArmGesture).toEqual({ upperArm: 0, lowerArm: 0, hand: 0 });
    });

    it("発話終了直後は余韻を即切りせず、reset() で保持状態を初期化する", () => {
        const state = new ChatSpeechMotionState();
        state.update(speakingInput({ beatId: 3 }), 0);
        state.update(speakingInput({ beatId: 3 }), 0.22);
        const tail = state.update(speakingInput({ isSpeaking: false, beatId: 3 }), 0.02);
        expect(Math.abs(tail.aiGesture)).toBeGreaterThan(0);

        state.reset();
        const cleared = state.update(speakingInput({ isSpeaking: false, beatId: 0 }), 0);
        expect(cleared.aiSpeaking).toBe(0);
        expect(cleared.aiGesture).toBe(0);
        expect(cleared.leftArmGesture).toEqual({ upperArm: 0, lowerArm: 0, hand: 0 });
        expect(cleared.rightArmGesture).toEqual({ upperArm: 0, lowerArm: 0, hand: 0 });
    });
});

type BeatSegmentSample = { time: number; upperArm: number; lowerArm: number; hand: number };

function collectBeatSamples(input: ChatAiSpeechInput): BeatSegmentSample[] {
    const state = new ChatSpeechMotionState();
    const step = 0.01;
    const samples: BeatSegmentSample[] = [];
    for (let i = 0; i <= 100; i += 1) {
        const sample = state.update(input, i === 0 ? 0 : step);
        const arm =
            sample.aiSpeechBeatDirection > 0 ? sample.rightArmGesture : sample.leftArmGesture;
        samples.push({ time: i * step, ...arm });
    }
    return samples;
}

function findPeakTime(
    samples: BeatSegmentSample[],
    segment: "upperArm" | "lowerArm" | "hand",
): number {
    let peakValue = -Infinity;
    let peakTime = 0;
    for (const sample of samples) {
        if (sample[segment] > peakValue) {
            peakValue = sample[segment];
            peakTime = sample.time;
        }
    }
    return peakTime;
}
