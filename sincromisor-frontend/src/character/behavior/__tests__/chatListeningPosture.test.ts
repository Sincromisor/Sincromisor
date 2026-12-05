import { expect, it } from "vitest";
import {
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "../characterBehaviorSnapshots";
import type { CharacterInteractionState } from "../characterBehaviorTypes";
import { ChatListeningPosture } from "../chatListeningPosture";

it("視線に遅れて胴を向け、長い発話の終端だけで一度うなずく", () => {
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
    expect(step(2230, "thinking").nod).toBeCloseTo(1);
    expect(step(2600, "thinking").nod).toBe(0);
    vad.lastSpeechEndedAtMs = 2900;
    expect(step(3430, "thinking").nod).toBe(0);
    expect(step(6000, "idle").nod).toBe(0);
    vad.lastSpeechEndedAtMs = 6100;
    vad.lastSpeechDurationMs = 650;
    expect(step(6630, "idle").nod).toBe(0);
    expect(step(7000, "idle").listening).toBeLessThan(0.001);
});
