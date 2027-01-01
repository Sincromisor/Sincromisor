import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AudioLipSyncController } from "../audioLipSyncController";

const mock = vi.hoisted(() => {
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const analyzer = {
        disconnect: vi.fn(),
        port: { close: vi.fn() },
        weights: { A: 1 },
        volume: 1,
    };
    const delay = { connect: vi.fn(), disconnect: vi.fn(), delayTime: { value: 0 } };
    const gain = { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } };
    const context = {
        audioWorklet: {},
        state: "running",
        resume: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
        createMediaStreamSource: vi.fn(() => source),
        createDelay: vi.fn(() => delay),
        createGain: vi.fn(() => gain),
        destination: {},
    };
    return { source, analyzer, delay, gain, context, createNode: vi.fn(async () => analyzer) };
});

vi.mock("wlipsync", () => ({
    createWLipSyncNode: mock.createNode,
    parseBinaryProfile: vi.fn(),
}));

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
        "AudioContext",
        class {
            constructor() {
                Object.assign(this, mock.context);
            }
        },
    );
    vi.stubGlobal("MediaStream", class {});
    vi.stubGlobal(
        "MediaStreamTrack",
        class extends EventTarget {
            readonly readyState = "live";
        },
    );
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", { querySelector: () => undefined });
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(new ArrayBuffer(1))),
    );
});

afterEach(() => vi.unstubAllGlobals());

function makeTrack(): MediaStreamTrack {
    return new MediaStreamTrack();
}

it("解析を分岐し60ms遅延を設定して消音中も解析する", async () => {
    const controller = new AudioLipSyncController();
    expect(await controller.prepare()).toBe(true);
    expect(await controller.attachTrack(makeTrack())).toBe(true);
    expect(mock.source.connect).toHaveBeenCalledWith(mock.analyzer);
    expect(mock.source.connect).toHaveBeenCalledWith(mock.delay);
    expect(mock.delay.delayTime.value).toBe(0.06);
    expect(mock.delay.connect).toHaveBeenCalledWith(mock.gain);
    expect(mock.gain.connect).toHaveBeenCalledWith(mock.context.destination);
    controller.setMuted(true);
    expect(mock.gain.gain.value).toBe(0);
    expect(controller.readFrame().aa).toBe(1);
    controller.setVolume(0.3);
    controller.setMuted(false);
    expect(mock.gain.gain.value).toBe(0.3);
    await controller.dispose();
    expect(mock.source.disconnect).toHaveBeenCalled();
    expect(mock.analyzer.port.close).toHaveBeenCalled();
    expect(mock.analyzer.disconnect).toHaveBeenCalled();
    expect(mock.delay.disconnect).toHaveBeenCalled();
    expect(mock.gain.disconnect).toHaveBeenCalled();
    expect(mock.context.close).toHaveBeenCalled();
    expect(controller.readFrame().speaking).toBe(false);
});

it("プロファイル取得失敗時は閉口して通常再生への復帰を通知する", async () => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(undefined, { status: 404 })),
    );
    const controller = new AudioLipSyncController();
    expect(await controller.attachTrack(makeTrack())).toBe(false);
    expect(mock.context.close).toHaveBeenCalled();
    expect(controller.readFrame().speaking).toBe(false);
});

it("AudioWorklet非対応時はコンテキストを解放する", async () => {
    vi.stubGlobal(
        "AudioContext",
        class {
            constructor() {
                Object.assign(this, mock.context, { audioWorklet: undefined });
            }
        },
    );
    const controller = new AudioLipSyncController();
    expect(await controller.prepare()).toBe(false);
    expect(mock.context.close).toHaveBeenCalled();
});

it("トラック差し替え・接続終了・ページ離脱で旧コンテキストを解放する", async () => {
    const controller = new AudioLipSyncController();
    const session = new AbortController();
    expect(await controller.attachTrack(makeTrack(), session.signal)).toBe(true);
    expect(await controller.attachTrack(makeTrack(), session.signal)).toBe(true);
    expect(mock.context.close).toHaveBeenCalledTimes(1);
    session.abort();
    expect(mock.context.close).toHaveBeenCalledTimes(2);
    expect(controller.readFrame().speaking).toBe(false);
    expect(await controller.attachTrack(makeTrack())).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(mock.context.close).toHaveBeenCalledTimes(3);
});

it("解析ノード初期化失敗時も閉口してコンテキストを解放する", async () => {
    mock.createNode.mockRejectedValueOnce(new Error("Initialization failed"));
    const controller = new AudioLipSyncController();
    expect(await controller.attachTrack(makeTrack())).toBe(false);
    expect(mock.context.close).toHaveBeenCalled();
    expect(controller.readFrame().speaking).toBe(false);
});

it("Chromium向け消音audioシンクを接続し解放時に停止する", async () => {
    const play = vi.fn(async () => {});
    const pause = vi.fn();
    const created: Array<{ muted: boolean; autoplay: boolean; srcObject: unknown }> = [];
    vi.stubGlobal(
        "Audio",
        class {
            muted = false;
            autoplay = false;
            srcObject: unknown = undefined;
            play = play;
            pause = pause;
            constructor() {
                created.push(this);
            }
        },
    );
    const controller = new AudioLipSyncController();
    expect(await controller.attachTrack(makeTrack())).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0].muted).toBe(true);
    expect(created[0].autoplay).toBe(true);
    expect(created[0].srcObject).toBeInstanceOf(MediaStream);
    expect(play).toHaveBeenCalledTimes(1);
    await controller.dispose();
    expect(pause).toHaveBeenCalledTimes(1);
});

it("前回の発話状態を保持してヒステリシス判定し、解放と差し替えでリセットする", async () => {
    const controller = new AudioLipSyncController();
    mock.analyzer.weights = { A: 1 };

    expect(await controller.attachTrack(makeTrack())).toBe(true);
    mock.analyzer.volume = 0.07;
    expect(controller.readFrame().speaking).toBe(true);

    mock.analyzer.volume = 0.04;
    expect(controller.readFrame().speaking).toBe(true);

    mock.analyzer.volume = 0.025;
    expect(controller.readFrame().speaking).toBe(false);

    mock.analyzer.volume = 0.04;
    expect(controller.readFrame().speaking).toBe(false);

    // 発話中のまま差し替えると履歴が初期化され、0.04では再び発話にならない。
    mock.analyzer.volume = 0.07;
    expect(controller.readFrame().speaking).toBe(true);
    expect(await controller.attachTrack(makeTrack())).toBe(true);
    mock.analyzer.volume = 0.04;
    expect(controller.readFrame().speaking).toBe(false);

    mock.analyzer.volume = 0.07;
    expect(controller.readFrame().speaking).toBe(true);
    await controller.dispose();
    mock.analyzer.volume = 0.04;
    expect(controller.readFrame().speaking).toBe(false);
});
