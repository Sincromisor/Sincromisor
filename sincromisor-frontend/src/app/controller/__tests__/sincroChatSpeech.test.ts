import { VRMExpression, VRMExpressionManager } from "@pixiv/three-vrm";
import { afterEach, expect, it, vi } from "vitest";
import { CharacterBehaviorState } from "../../../character/behavior/characterBehaviorState";
import { FaceEmotionController } from "../../../character/behavior/faceEmotionController";
import { FaceMorphController } from "../../../character/behavior/faceMorphController";
import { TalkManager } from "../../../features/conversation/talk/talkManager";
import type { ChatMessage, TelopChannelMessage } from "../../../features/rtc/rtcMessage";
import { SincroRtcSessionController } from "../sincroRtcSessionController";

const clients = vi.hoisted(() => {
    class Client {
        textChannelCallback = (_message: ChatMessage) => {};
        telopChannelCallback = (_message: TelopChannelMessage) => {};
        sessionResetCallback = () => {};
        setMute = vi.fn();
        start = vi.fn();
        stop = vi.fn();
        constructor() {
            list.push(this);
        }
    }
    const list: Client[] = [];
    return { Client, list };
});
vi.mock("../../../features/rtc/rtcTalkClient", () => ({ RTCTalkClient: clients.Client }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

async function chat() {
    vi.stubGlobal(
        "MediaStreamTrack",
        class extends EventTarget {
            kind = "audio";
        },
    );
    const talk = TalkManager.getManager();
    const state = CharacterBehaviorState.getManager();
    let now = performance.now() + 2000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const controller = new SincroRtcSessionController({ setLocalAudioTrack: vi.fn() }, talk, {
        getConfig: async () => ({
            offerURL: "/offer",
            candidateURL: "/candidate",
            iceServers: [],
            conversationModes: ["chat"],
        }),
    });
    await controller.start(new MediaStreamTrack(), "chat");
    const channel = clients.list.pop();
    if (!channel) throw new Error("Missing RTC client");
    const model = new VRMExpressionManager();
    for (const name of ["aa", "ih", "ou", "ee", "oh", "sad"])
        model.registerExpression(new VRMExpression(name));
    const mouth = new FaceMorphController(model);
    const emotion = new FaceEmotionController(model);
    function draw() {
        const snapshot = state.update(now);
        mouth.update(snapshot);
        emotion.update(snapshot);
        return snapshot.aiSpeech;
    }
    return {
        channel,
        talk,
        model,
        draw,
        advance: (ms: number) => {
            now += ms;
        },
    };
}

const first = {
    speech_id: 0,
    timestamp: 0,
    message: "確認",
    text: "あ",
    vowel: "a",
    length: 0.1,
    new_text: true,
};
it("接続の置換で発話と表情を解除し、継続通知から旧母音を復元しない", async () => {
    const { channel, talk, model, draw, advance } = await chat();
    const text = {
        message_id: "same",
        message_type: "system",
        speaker_id: "system",
        speaker_name: "system",
        speech_id: 0,
        message: "確認",
        expression_code: 2,
        created_at: 0,
    };
    channel.textChannelCallback(text);
    channel.telopChannelCallback(first);
    draw();
    advance(80);
    expect(draw().expressionCode).toBe(2);
    expect(model.getValue("sad")).toBeGreaterThan(0);
    expect(model.getValue("aa")).toBeGreaterThan(0);
    const continuation = { ...first, new_text: false, timestamp: 0.04 };
    advance(40);
    channel.telopChannelCallback(continuation);
    expect(draw().currentVowel).toBe("a");
    const previous = talk.getTelopTextSegmentsSnapshot();
    channel.sessionResetCallback();
    advance(16);
    const cleared = draw();
    expect(cleared.isSpeaking).toBe(false);
    expect(cleared.currentVowel).toBeUndefined();
    expect(cleared.currentMoraDeadlineMs).toBeUndefined();
    expect(model.getValue("sad")).toBe(0);
    const closing = model.getValue("aa") ?? 0;
    expect(closing).toBeGreaterThan(0);
    channel.telopChannelCallback(continuation);
    advance(48);
    expect(draw().isSpeaking).toBe(false);
    expect(model.getValue("aa")).toBeLessThan(closing);
    expect(talk.getTelopTextSegmentsSnapshot()).toEqual(previous);
    channel.telopChannelCallback({ ...first, timestamp: 0.06, text: "い", vowel: "i" });
    expect(draw().expressionCode).toBeUndefined();
    expect(model.getValue("sad")).toBe(0);
    expect(
        talk
            .getTelopTextSegmentsSnapshot()
            .slice(-2)
            .map((row) => row.text),
    ).toEqual(["あ", "い"]);
    channel.textChannelCallback(text);
    draw();
    advance(40);
    draw();
    expect(model.getValue("sad")).toBeGreaterThan(0);
});

it("同じ描画フレームに届く新接続の同母音を長音として扱わない", async () => {
    async function nextWeight(reset: boolean) {
        const { channel, draw, model, advance } = await chat();
        channel.telopChannelCallback(first);
        draw();
        advance(80);
        draw();
        if (reset) channel.sessionResetCallback();
        channel.telopChannelCallback({ ...first, timestamp: 0.1 });
        advance(16);
        draw();
        return model.getValue("aa") ?? 0;
    }
    const continued = await nextWeight(false);
    vi.restoreAllMocks();
    const restarted = await nextWeight(true);
    expect(restarted).toBeGreaterThan(0);
    expect(restarted).toBeLessThan(continued);
});
