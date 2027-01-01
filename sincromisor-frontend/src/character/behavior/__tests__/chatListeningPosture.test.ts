import { expect, it } from "vitest";
import {
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "../characterBehaviorSnapshots";
import type { CharacterInteractionState } from "../characterBehaviorTypes";
import { ChatListeningPosture, evaluateNodEnvelope } from "../chatListeningPosture";

it("視線に遅れて胴を向け、長い発話の終端だけで予備動作付きに一度うなずく", () => {
    const posture = new ChatListeningPosture();
    const vad = createDefaultBehaviorVadSnapshot();
    const gaze = createDefaultBehaviorGazeSnapshot();
    let last = 0;
    const step = (t: number, state: CharacterInteractionState) => {
        const result = posture.update({ vad, gaze, state }, t, (t - last) / 1000);
        last = t;
        return result;
    };
    vad.isSpeech = true;
    expect(step(50, "user_speaking").listening).toBeLessThan(0.2);
    expect(step(300, "user_speaking").yaw).toBe(0);
    gaze.detected = true;
    gaze.targetX = 1;
    const turning = step(320, "user_speaking");
    expect(turning.yaw).toBeLessThan(0);
    expect(step(1000, "user_speaking").yaw).toBeLessThan(turning.yaw);
    gaze.targetX = 0;
    expect(step(1700, "user_speaking").yaw).toBeGreaterThan(0);
    vad.isSpeech = false;
    vad.lastSpeechEndedAtMs = 1700;
    vad.lastSpeechDurationMs = 1700;
    expect(step(1750, "thinking").listening).toBeGreaterThan(0.8);
    expect(step(1900, "thinking").nod).toBe(0);
    // nodStart = 1920ms, duration = 620ms。開始直後に負の予備動作、進行度 0.42（2180ms）付近で頂点 1.0。
    expect(step(1970, "thinking").nod).toBeLessThan(-0.1);
    expect(step(2180, "thinking").nod).toBeCloseTo(1, 2);
    const returning = step(2360, "thinking").nod;
    expect(returning).toBeGreaterThan(0);
    expect(returning).toBeLessThan(0.6);
    expect(step(2600, "thinking").nod).toBe(0);
    vad.lastSpeechEndedAtMs = 2900;
    expect(step(3430, "thinking").nod).toBe(0);
    expect(step(6000, "idle").nod).toBe(0);
    vad.lastSpeechEndedAtMs = 6100;
    vad.lastSpeechDurationMs = 650;
    expect(step(6630, "idle").nod).toBe(0);
    expect(step(7000, "idle").listening).toBeLessThan(0.001);
});

it("うなずき波形は負の予備動作のあと素早く頂点に達し、緩やかに戻る非対称曲線になる", () => {
    expect(evaluateNodEnvelope(0)).toBe(0);
    expect(evaluateNodEnvelope(1)).toBe(0);
    expect(evaluateNodEnvelope(-0.1)).toBe(0);
    expect(evaluateNodEnvelope(0.08)).toBeCloseTo(-0.14, 4);
    expect(evaluateNodEnvelope(0.16)).toBeCloseTo(0, 6);
    expect(evaluateNodEnvelope(0.42)).toBeCloseTo(1, 6);
    // 頂点前（0.29: 降りの中点）より頂点後（0.71: 戻りの中点）の方が緩やかに遷移する。
    expect(evaluateNodEnvelope(0.71)).toBeGreaterThan(0.2);
    expect(evaluateNodEnvelope(0.71)).toBeLessThan(0.5);
});
