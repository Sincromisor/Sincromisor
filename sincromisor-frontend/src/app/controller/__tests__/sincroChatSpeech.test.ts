import { VRMExpression, VRMExpressionManager } from "@pixiv/three-vrm";
import { afterEach, expect, it, vi } from "vitest";
import synthesis from "../../../../../sincromisor-server/sincro-rtc/assets/playback/default/synthesis.json";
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
            authMode: "disabled",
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

const SAMPLE_RATE = 48000;
const AUDIO_SAMPLES = SAMPLE_RATE / 50;
const DRAW_SAMPLES = SAMPLE_RATE / 60;

// Goの送出と同じく累積秒をサンプル境界で丸め、20ミリ秒枠の先頭を含むモーラだけを送る。
// 同梱台詞の「確認します」から末尾の無音までを、元の発話内時刻のまま抜き出す。
function speechFrames() {
    const frames: TelopChannelMessage[] = [];
    let seconds = 0;
    let start = 0;
    const samples = Math.round(synthesis.speaking_time * SAMPLE_RATE);
    for (const mora of synthesis.mora_queue) {
        seconds += mora.length;
        const end = Math.min(samples, Math.round(seconds * SAMPLE_RATE));
        const firstSample = Math.ceil(start / AUDIO_SAMPLES) * AUDIO_SAMPLES;
        for (let sample = firstSample; sample < end; sample += AUDIO_SAMPLES) {
            if (frames.length === 0 && mora.text !== "カ") continue;
            frames.push({
                speech_id: 0,
                timestamp: sample / SAMPLE_RATE,
                length: (end - start) / SAMPLE_RATE,
                new_text: sample === firstSample,
                text: mora.text ?? "",
                vowel: mora.vowel ?? "",
                message: synthesis.message,
            });
        }
        start = end;
    }
    return frames;
}

async function renderSpeech() {
    const { channel, draw, model, advance, talk } = await chat();
    const frames = speechFrames();
    const origin = Math.round(frames[0].timestamp * SAMPLE_RATE);
    const observations = [];
    // 最初の送信から8ミリ秒ずらすと、クの期限とニの先頭の間にも描画が入る。
    let clock = origin + (8 * SAMPLE_RATE) / 1000 - DRAW_SAMPLES;
    const moveTo = (sample: number) => {
        advance(((sample - clock) * 1000) / SAMPLE_RATE);
        clock = sample;
    };
    let sent = 0;
    draw();
    for (let sample = clock + DRAW_SAMPLES; sample < SAMPLE_RATE * 4.5; sample += DRAW_SAMPLES) {
        while (sent < frames.length && origin + sent * AUDIO_SAMPLES <= sample) {
            moveTo(origin + sent * AUDIO_SAMPLES);
            const packet = frames[sent++];
            channel.telopChannelCallback(packet);
            // ニの先頭直後に古いカの先頭が遅着する。次の継続通知までの描画で旧母音への逆戻りを検出する。
            if (packet.new_text && packet.text === "ニ") channel.telopChannelCallback(frames[0]);
        }
        moveTo(sample);
        const speech = draw();
        const weight = (key: string) => model.getValue(key) ?? 0;
        observations.push({
            ms: (sample * 1000) / SAMPLE_RATE,
            pastDeadline:
                speech.currentMoraDeadlineMs !== undefined &&
                performance.now() > speech.currentMoraDeadlineMs,
            text: speech.currentText,
            speaking: speech.isSpeaking,
            aa: weight("aa"),
            ou: weight("ou"),
            ih: weight("ih"),
            total: ["aa", "ih", "ou", "ee", "oh"].reduce((sum, key) => sum + weight(key), 0),
        });
    }
    expect(talk.getTelopTextSegmentsSnapshot().pop()?.text).toBe("カクニンシマス ");
    return observations;
}

it("chatのカ→ク、ク→ニでは切替の最初の描画から次の母音が動き、遅着したカに戻らない", async () => {
    const rows = await renderSpeech();
    for (const [text, key] of [
        ["ク", "ou"],
        ["ニ", "ih"],
    ] as const) {
        const i = rows.findIndex((row) => row.text === text);
        expect(i).toBeGreaterThan(0);
        expect(rows[i][key], text).toBeGreaterThan(rows[i - 1][key]);
    }
    const ni = rows.findIndex((row) => row.ms >= 3180);
    expect(rows[ni].text).toBe("ニ");
    expect(rows[ni].aa).toBeLessThanOrEqual(rows[ni - 1].aa);
    expect(rows[rows.length - 1]).toMatchObject({ speaking: false, total: 0 });
});

it("クの期限を過ぎてもニの先頭を受ける前に閉じ始めない", async () => {
    const rows = await renderSpeech();
    const ni = rows.findIndex((row) => row.ms >= 3180);
    const before = rows[ni - 2],
        grace = rows[ni - 1],
        next = rows[ni];

    expect(before.pastDeadline).toBe(false);
    expect(grace.pastDeadline).toBe(true);
    expect(grace.text).toBe("ク");
    expect(next.text).toBe("ニ");
    // 1描画間隔で失うウの重みが、切替の最初の1描画でイが補える分を超えると口が早く閉じる。
    expect(before.ou - grace.ou).toBeLessThan(next.ih - grace.ih);
});
