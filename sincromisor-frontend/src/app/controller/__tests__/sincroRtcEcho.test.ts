import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import layoutFixture from "../../../../../sincromisor-server/sincro-rtc/internal/signaling/testdata/rtc-mode-layouts.json?raw";
import type { SincroRTCConfig } from "../../../features/rtc/rtcBoundarySchema";
import { parseSincroRTCConfig } from "../../../features/rtc/rtcBoundarySchema";
import type { TelopChannelMessage } from "../../../features/rtc/rtcMessage";
import { SincroRtcSessionController } from "../sincroRtcSessionController";

const clients = vi.hoisted(() => {
    const list: Array<{
        sessionResetCallback?: () => void;
        setMute: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
        telopChannelCallback?: (message: TelopChannelMessage) => void;
    }> = [];
    return list;
});
vi.mock("../../../features/rtc/rtcTalkClient", () => ({
    RTCTalkClient: class {
        setMute = vi.fn();
        stop = vi.fn();
        start = vi.fn();
        constructor() {
            clients.push(this);
        }
    },
}));

beforeEach(() => {
    vi.stubGlobal(
        "MediaStreamTrack",
        class extends EventTarget {
            kind = "audio";
            stop = vi.fn();
        },
    );
});
afterEach(() => vi.unstubAllGlobals());

const config: SincroRTCConfig = {
    authMode: "disabled",
    offerURL: "/offer",
    candidateURL: "/candidate",
    iceServers: [],
    conversationModes: ["chat", "sincro"],
};

it.each(["echo", "playback"])(
    "%sは自動ミュートを無視し、手動操作を維持して通常モードへ復帰する",
    async (mode) => {
        const controller = new SincroRtcSessionController(
            { setLocalAudioTrack: vi.fn() },
            {
                addTextChannelMessage: vi.fn(),
                addTelopChannelMessage: vi.fn(),
                beginSession: vi.fn(),
            },
            {
                getConfig: vi.fn().mockResolvedValue(config),
            },
        );
        const track = new MediaStreamTrack();

        await controller.start(track, mode);
        const echo = clients[clients.length - 1];
        controller.setAutoMute(true);
        expect(echo.setMute).toHaveBeenLastCalledWith(false);
        controller.setManualMute(true);
        controller.setAutoMute(false);
        expect(echo.setMute).toHaveBeenLastCalledWith(true);
        controller.setManualMute(false);
        expect(echo.setMute).toHaveBeenLastCalledWith(false);
        controller.stop();
        expect(echo.stop).toHaveBeenCalledOnce();
        await controller.start(track, "chat");
        const chat = clients[clients.length - 1];
        controller.setAutoMute(true);
        expect(chat.setMute).toHaveBeenLastCalledWith(true);
        controller.setManualMute(true);
        controller.setAutoMute(false);
        expect(chat.setMute).toHaveBeenLastCalledWith(true);
        controller.setManualMute(false);
        expect(chat.setMute).toHaveBeenLastCalledWith(false);
        controller.stop();
    },
);

it.each(["playback", "chat"])(
    "%sで旧発話・過去時刻の順不同テロップを戻さず再接続時は判定をリセットする",
    async (mode) => {
        const addTelopChannelMessage = vi.fn();
        const beginSession = vi.fn();
        const controller = new SincroRtcSessionController(
            { setLocalAudioTrack: vi.fn() },
            { addTextChannelMessage: vi.fn(), addTelopChannelMessage, beginSession },
            {
                getConfig: vi.fn().mockResolvedValue(config),
            },
        );
        const track = new MediaStreamTrack();
        await controller.start(track, mode);
        const message = (speech_id: number, timestamp: number): TelopChannelMessage => ({
            speech_id,
            timestamp,
            message: "確認",
            text: "か",
            vowel: "a",
            length: 0.1,
            new_text: true,
        });
        const callback = clients[clients.length - 1]?.telopChannelCallback;
        callback?.(message(1, 3));
        callback?.(message(2, 0));
        callback?.(message(1, 3.5));
        callback?.(message(2, 0.5));
        callback?.(message(2, 0.2));
        expect(addTelopChannelMessage).toHaveBeenCalledTimes(3);
        expect(beginSession).toHaveBeenCalledTimes(1);
        clients[clients.length - 1]?.sessionResetCallback?.();
        expect(beginSession).toHaveBeenCalledTimes(2);
        clients[clients.length - 1]?.telopChannelCallback?.(message(1, 0));
        expect(addTelopChannelMessage).toHaveBeenCalledTimes(4);
        controller.stop();
    },
);

it("設定取得中の開始を保留し、停止後には遅延接続を作らない", async () => {
    let resolveConfig = (_value: typeof config) => {};
    const getConfig = vi.fn(
        () =>
            new Promise<typeof config>((resolve) => {
                resolveConfig = resolve;
            }),
    );
    const controller = new SincroRtcSessionController(
        { setLocalAudioTrack: vi.fn() },
        {
            addTextChannelMessage: vi.fn(),
            addTelopChannelMessage: vi.fn(),
            beginSession: vi.fn(),
        },
        { getConfig },
    );
    const track = new MediaStreamTrack();
    const before = clients.length;
    const starting = controller.start(track, "chat");
    expect(clients).toHaveLength(before);
    resolveConfig(config);
    await starting;
    expect(clients).toHaveLength(before + 1);
    controller.stop();
    const pending = controller.start(track, "chat");
    controller.stop();
    resolveConfig(config);
    await pending;
    expect(clients).toHaveLength(before + 1);
    expect(track.stop).not.toHaveBeenCalled();
});

it("設定取得失敗後の明示開始で接続できる", async () => {
    const getConfig = vi
        .fn()
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockResolvedValueOnce(config);
    const controller = new SincroRtcSessionController(
        { setLocalAudioTrack: vi.fn() },
        {
            addTextChannelMessage: vi.fn(),
            addTelopChannelMessage: vi.fn(),
            beginSession: vi.fn(),
        },
        { getConfig },
    );
    const track = new MediaStreamTrack();
    const before = clients.length;
    await controller.start(track, "chat");
    expect(clients).toHaveLength(before);
    await controller.start(track, "chat");
    expect(clients).toHaveLength(before + 1);
    controller.stop();
});

const layouts = z
    .array(z.object({ layout: z.string(), conversationModes: z.array(z.string()) }))
    .parse(JSON.parse(layoutFixture));

it.each(layouts)("$layout の会話と診断を新規接続前に判定する", async ({ conversationModes }) => {
    const controller = new SincroRtcSessionController(
        { setLocalAudioTrack: vi.fn() },
        {
            addTextChannelMessage: vi.fn(),
            addTelopChannelMessage: vi.fn(),
            beginSession: vi.fn(),
        },
        { getConfig: async () => parseSincroRTCConfig({ ...config, conversationModes }) },
    );
    const track = new MediaStreamTrack();
    for (const mode of ["chat", "sincro", "echo", "playback"]) {
        const before = clients.length;
        await controller.start(track, mode);
        expect(clients.length > before).toBe(
            mode === "echo" || mode === "playback" || conversationModes.includes(mode),
        );
    }
    controller.stop();
});
