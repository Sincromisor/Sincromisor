import { expect, it, vi } from "vitest";
import type { VadStateReport } from "../../../features/media/userMedia/userMediaManager";
import { CharacterBehaviorState } from "../characterBehaviorState";
import { createEyeTargetRuntimeState, updateEyeTarget } from "../eyeBehaviorTarget";

vi.mock("../../../features/conversation/talk/talkManager", () => ({
    TalkManager: { getManager: () => ({ subscribe: () => {}, currentMora: () => undefined }) },
}));

it("カメラなしの一往復で待ちの開始・解除と視線の往復を描画時刻で決める", () => {
    const state = CharacterBehaviorState.getManager();
    const eye = createEyeTargetRuntimeState(100000);
    const report = (on: boolean, time: number) =>
        state.applyVadState({ isSpeech: on, rms: 0, peak: 0 } as VadStateReport, time);
    function talk(start: number) {
        report(true, start);
        report(true, start + 500);
        report(false, start + 1000);
    }
    function sample(t: number) {
        const snapshot = state.update(t);
        return { state: snapshot.state, x: updateEyeTarget({ snapshot, nowMs: t, state: eye }).x };
    }
    const reply = (t: number) =>
        state["applyTelopChannelMessage"](
            {
                timestamp: t,
                speech_id: 1,
                new_text: true,
                text: "あ",
                vowel: "a",
                length: 0.1,
                message: "あ",
            },
            t,
        );
    talk(2000);
    expect(sample(3100)).toEqual({ state: "thinking", x: 0.5 });
    reply(3200);
    expect(sample(3200)).toEqual({ state: "ai_speaking", x: 0.5 });
    expect(sample(3900).state).toBe("idle");
    talk(4000);
    expect(sample(6800)).toEqual({ state: "thinking", x: 0.425 });
    reply(7000);
    expect(sample(7000).x).toBe(0.5);
    sample(7800);
    talk(8000);
    report(true, 10000);
    report(true, 10300);
    expect(sample(10300)).toEqual({ state: "user_speaking", x: 0.5 });
    report(false, 11000);
    expect(sample(17000)).toEqual({ state: "idle", x: 0.5 });
    talk(18000);
    state.setError("停止", 19100);
    state.setError(undefined, 19200);
    expect(sample(19200).state).toBe("idle");
    talk(20000);
    state.setTalkMode("sincro", 21100);
    state.setTalkMode("chat", 21200);
    expect(sample(22000).state).toBe("idle");
});

it("モーラのない応答でも発話動作と応答待ちを受信音声に合わせる", () => {
    const state = CharacterBehaviorState.getManager();
    state.setTalkMode("chat");
    state.applyVadState({ isSpeech: true, rms: 0, peak: 0 } as VadStateReport, 50000);
    state.applyVadState({ isSpeech: true, rms: 0, peak: 0 } as VadStateReport, 50500);
    state.applyVadState({ isSpeech: false, rms: 0, peak: 0 } as VadStateReport, 51000);
    expect(state.update(51100).state).toBe("thinking");
    let speaking = true;
    state.setAudioLipSyncReader(() => ({ aa: 1, ih: 0, ou: 0, ee: 0, oh: 0, volume: 1, speaking }));
    try {
        expect(state.update(51200)).toMatchObject({
            state: "ai_speaking",
            aiSpeech: { isSpeaking: true },
        });
        speaking = false;
        expect(state.update(51400)).toMatchObject({
            state: "idle",
            aiSpeech: { isSpeaking: false },
        });
    } finally {
        state.setAudioLipSyncReader(undefined);
    }
});
