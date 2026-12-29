import { afterEach, expect, it, vi } from "vitest";
import { createRtcDataChannels } from "../rtcDataChannels";
import { ChatMessageBuilder } from "../rtcMessage";
import { setupRtcPeerConnectionEvents } from "../rtcPeerConnectionEvents";
import { createRtcPeerConnectionBundle } from "../rtcPeerConnectionFactory";
import { setupRtcRemoteTrackHandlers } from "../rtcRemoteTrackHandlers";

afterEach(() => vi.unstubAllGlobals());

function createLogger() {
    return {
        addRtcEventLog: vi.fn(),
        updateConnectionState: vi.fn(),
        addTelopChannelLog: vi.fn(),
        addTextChannelLog: vi.fn(),
        newIceConnectionState: vi.fn(),
        newIceGatheringState: vi.fn(),
        newSignalingState: vi.fn(),
        updateIceConnectionState: vi.fn(),
        updateIceGatheringState: vi.fn(),
        updateSignalingState: vi.fn(),
        setRemoteAudioTrack: vi.fn(),
    };
}

it("世代中断でICE・シグナリング・トラック・DataChannelの購読をすべて解除する", () => {
    const controller = new AbortController();
    const channels = new Map<string, EventTarget>();
    const target = Object.assign(new EventTarget(), {
        connectionState: "connected",
        iceConnectionState: "connected",
        iceGatheringState: "complete",
        signalingState: "stable",
        createDataChannel: (label: string) => {
            const channel = new EventTarget();
            channels.set(label, channel);
            return channel;
        },
    });
    const peerConnection = target as unknown as RTCPeerConnection; // reason: ブラウザー通信だけを代替し、購読と解除は標準EventTargetで検証する。
    const logger = createLogger();
    const onConnectionStateChange = vi.fn();
    const onIceConnectionStateChange = vi.fn();
    const sendIceCandidate = vi.fn();
    const onTextMessage = vi.fn();
    const onTelopMessage = vi.fn();
    const params = { logger, peerConnection, signal: controller.signal };
    setupRtcPeerConnectionEvents({
        ...params,
        onConnectionStateChange,
        onIceConnectionStateChange,
        sendIceCandidate,
    });
    setupRtcRemoteTrackHandlers(params);
    createRtcDataChannels({ ...params, onTextMessage, onTelopMessage });
    const mediaElement = { srcObject: undefined };
    const querySelector = vi.fn(() => mediaElement);
    vi.stubGlobal("document", { querySelector });
    const track = Object.assign(new EventTarget(), { kind: "audio" });
    const stream = {};
    const message = new ChatMessageBuilder({
        message: "テスト",
        messageType: "system",
        speakerId: "test",
        speakerName: "テスト",
        speechId: 1,
    });
    const dispatch = () => {
        for (const type of [
            "connectionstatechange",
            "iceconnectionstatechange",
            "icegatheringstatechange",
            "signalingstatechange",
            "icecandidateerror",
        ]) {
            target.dispatchEvent(new Event(type));
        }
        target.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: null }));
        target.dispatchEvent(Object.assign(new Event("track"), { track, streams: [stream] }));
        for (const channel of channels.values()) {
            channel.dispatchEvent(new Event("open"));
            channel.dispatchEvent(new Event("close"));
        }
        channels
            .get("text_ch")
            ?.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
        channels.get("telop_ch")?.dispatchEvent(
            new MessageEvent("message", {
                data: JSON.stringify({
                    speech_id: 1,
                    timestamp: 0,
                    message: "テスト",
                    vowel: "o",
                    text: "と",
                    length: 0.1,
                    new_text: true,
                }),
            }),
        );
    };
    dispatch();
    expect(onConnectionStateChange).toHaveBeenCalledExactlyOnceWith("connected");
    expect(onIceConnectionStateChange).toHaveBeenCalledExactlyOnceWith("connected");
    expect(sendIceCandidate).toHaveBeenCalledExactlyOnceWith(null);
    expect(onTextMessage).toHaveBeenCalledOnce();
    expect(onTelopMessage).toHaveBeenCalledOnce();
    expect(mediaElement.srcObject).toBe(stream);
    expect(logger.updateIceGatheringState).toHaveBeenCalledExactlyOnceWith("complete");
    expect(logger.updateSignalingState).toHaveBeenCalledExactlyOnceWith("stable");

    controller.abort();
    vi.clearAllMocks();
    dispatch();
    for (const callback of [
        ...Object.values(logger),
        onConnectionStateChange,
        onIceConnectionStateChange,
        sendIceCandidate,
        onTextMessage,
        onTelopMessage,
        querySelector,
    ]) {
        expect(callback).not.toHaveBeenCalled();
    }
});

it("接続準備の途中失敗はチャネルと購読を回収し、再試行用の音声を保持する", () => {
    const close = vi.fn();
    const channel = new EventTarget();
    class Peer extends EventTarget {
        close = close;
        createDataChannel = () => channel;
        addTrack() {
            throw new Error("Cannot attach track");
        }
    }
    vi.stubGlobal("RTCPeerConnection", Peer);
    const logger = createLogger();
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    expect(() =>
        createRtcPeerConnectionBundle({
            audioTrack: track as unknown as MediaStreamTrack, // reason: 停止呼び出しの有無を模擬トラックで検証する。
            logger,
            onConnectionStateChange: vi.fn(),
            onIceConnectionStateChange: vi.fn(),
            onTelopMessage: vi.fn(),
            onTextMessage: vi.fn(),
            sendIceCandidate: vi.fn(),
            sincroConfig: {
                authMode: "disabled",
                offerURL: "/offer",
                candidateURL: "/candidate",
                conversationModes: ["chat"],
                iceServers: [],
            },
            signal: new AbortController().signal,
        }),
    ).toThrow("Cannot attach track");
    expect(close).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    channel.dispatchEvent(new Event("open"));
    expect(logger.addRtcEventLog).not.toHaveBeenCalled();
});
