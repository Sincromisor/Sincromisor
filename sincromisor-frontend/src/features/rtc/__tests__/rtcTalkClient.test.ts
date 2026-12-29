import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TalkManager } from "../../conversation/talk/talkManager";
import type { TranslateEvent } from "../../translate/translateTypes";
import type { OfferResponse } from "../rtcBoundarySchema";
import { rtcConfigManager, type SincroRTCConfig } from "../sincroRtcConfigManager";

type OwnerCallbacks = {
    audioTrack: MediaStreamTrack;
    signal: AbortSignal;
    onConnectionStateChange: (state: RTCPeerConnectionState) => void;
    onIceConnectionStateChange: (state: RTCIceConnectionState) => void;
    onTranslateEvent?: (event: TranslateEvent) => void;
    sendIceCandidate: (candidate: RTCIceCandidateInit | null) => void;
};

const mocks = vi.hoisted(() => {
    const bundles: Array<{
        peerConnection: {
            getSenders: ReturnType<typeof vi.fn>;
            signalingState: RTCSignalingState;
            connectionState: RTCPeerConnectionState;
        };
        telopChannel: { close: ReturnType<typeof vi.fn> };
        textChannel: { close: ReturnType<typeof vi.fn> };
    }> = [];
    const callbacks: OwnerCallbacks[] = [];
    return {
        bundles,
        callbacks,
        candidateSend: vi.fn(),
        closeBundle: vi.fn(),
        createBundle: vi.fn((params: OwnerCallbacks) => {
            callbacks.push(params);
            const bundle: (typeof bundles)[number] = {
                peerConnection: {
                    getSenders: vi.fn(() => []),
                    signalingState: "stable",
                    connectionState: "new",
                },
                telopChannel: { close: vi.fn() },
                textChannel: { close: vi.fn() },
            };
            bundles.push(bundle);
            return bundle;
        }),
        healthMessages: [] as (string | undefined)[],
        negotiation: vi.fn(),
        replaceAudioTrack: vi.fn(),
        systemErrors: [] as string[],
    };
});

vi.mock("../rtcPeerConnectionFactory", () => ({
    createRtcPeerConnectionBundle: mocks.createBundle,
}));
vi.mock("../rtcPeerConnectionShutdown", () => ({
    closeRtcPeerConnection: mocks.closeBundle,
}));
vi.mock("../rtcNegotiation", () => ({
    negotiateRtcSession: mocks.negotiation,
}));
vi.mock("../rtcIceCandidateSender", () => ({
    sendRtcIceCandidate: mocks.candidateSend,
}));
vi.mock("../rtcAudioTrackSender", () => ({
    replaceRtcAudioTrack: mocks.replaceAudioTrack,
    setRtcAudioMute: vi.fn(),
}));
vi.mock("../rtcBundleDiagnostics", () => ({
    RtcBundleDiagnostics: class {
        captureFailure(): Promise<void> {
            return Promise.resolve();
        }
        resetFailureCapture(): void {}
        start(): void {}
        stop(): void {}
    },
}));
vi.mock("../../debug/model/debugConsoleManager", () => ({
    DebugConsoleManager: {
        getManager: () => ({
            addRtcEventLog: vi.fn(),
            resetRealtimeStats: vi.fn(),
        }),
    },
}));
vi.mock("../../conversation/chat/model/chatMessageService", () => ({
    ChatMessageService: {
        getService: () => ({
            writeErrorMessage: (message: string) => mocks.systemErrors.push(message),
            writeSystemMessage: vi.fn(),
        }),
    },
}));

import { RtcSignalingHttpError } from "../rtcSignalingHttp";
import { RTCTalkClient } from "../rtcTalkClient";

function answer(sessionId: string, revision?: number): OfferResponse {
    return {
        offer_revision: revision,
        sdp: "v=0",
        session_id: sessionId,
        type: "answer",
    };
}

function createAudioTrack(label = "audio"): MediaStreamTrack {
    return Object.assign(Object.create(EventTarget.prototype), {
        enabled: true,
        kind: "audio",
        label,
        readyState: "live",
        stop: vi.fn(),
    });
}

function deferred<T>(): {
    promise: Promise<T>;
    reject: (reason?: unknown) => void;
    resolve: (value: T) => void;
} {
    let resolvePromise = (_value: T) => {};
    let rejectPromise = (_reason?: unknown) => {};
    const promise = new Promise<T>((resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;
    });
    return { promise, reject: rejectPromise, resolve: resolvePromise };
}

async function settle(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

function createClient(track = createAudioTrack(), mode = "chat"): RTCTalkClient {
    const client = new RTCTalkClient({
        sincroConfig: {
            authMode: "disabled",
            candidateURL: "/candidate",
            conversationModes: ["chat", "sincro", "translate"],
            iceServers: [],
            offerURL: "/offer",
        },
        audioTrack: track,
        talkMode: mode,
    });
    client.rtcHealthCallback = (message) => mocks.healthMessages.push(message);
    return client;
}

const refreshed: SincroRTCConfig = {
    authMode: "disabled",
    offerURL: "/next-offer",
    candidateURL: "/next-candidate",
    iceServers: [{ urls: "stun:example.test" }],
    conversationModes: ["chat"],
};
beforeEach(() => {
    vi.spyOn(rtcConfigManager, "getConfig").mockResolvedValue(refreshed);
    mocks.bundles.length = 0;
    mocks.callbacks.length = 0;
    mocks.healthMessages.length = 0;
    mocks.systemErrors.length = 0;
    mocks.candidateSend.mockReset().mockResolvedValue(undefined);
    mocks.closeBundle.mockReset();
    mocks.createBundle.mockClear();
    mocks.negotiation.mockReset();
    mocks.replaceAudioTrack.mockReset().mockResolvedValue(undefined);
    vi.spyOn(crypto, "randomUUID")
        .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
        .mockReturnValueOnce("00000000-0000-4000-8000-000000000002")
        .mockReturnValue("00000000-0000-4000-8000-000000000003");
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("RTCTalkClient owner state machine", () => {
    it("keeps initial and failed restart Offer generation single-flight", async () => {
        const initial = deferred<OfferResponse>();
        mocks.negotiation.mockReturnValueOnce(initial.promise);
        const client = createClient();

        const firstStart = client.start();
        const secondStart = client.start();
        expect(mocks.negotiation).toHaveBeenCalledTimes(1);
        initial.resolve(answer("session-1", 1));
        await Promise.all([firstStart, secondStart]);

        const restart = deferred<OfferResponse>();
        mocks.negotiation.mockReturnValueOnce(restart.promise);
        mocks.callbacks[0]?.onIceConnectionStateChange("failed");
        mocks.callbacks[0]?.onIceConnectionStateChange("failed");
        await vi.waitFor(() => expect(mocks.negotiation).toHaveBeenCalledTimes(2));
        restart.resolve(answer("session-1", 2));
        expect(rtcConfigManager.getConfig).not.toHaveBeenCalled();
        await settle();
        expect(mocks.negotiation.mock.calls[1]?.[0].forceIceRestart).toBe(true);
        expect(mocks.negotiation.mock.calls[1]?.[0].identity).toMatchObject({
            requestId: "00000000-0000-4000-8000-000000000001",
            revision: 2,
            sessionId: "session-1",
        });
    });

    it("keeps one failed restart intent while post-Answer candidates finish", async () => {
        const initial = deferred<OfferResponse>();
        const candidate = deferred<void>();
        mocks.negotiation
            .mockReturnValueOnce(initial.promise)
            .mockResolvedValueOnce(answer("session-1", 2));
        mocks.candidateSend.mockReturnValueOnce(candidate.promise);
        const client = createClient();
        const start = client.start();
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-1" });

        initial.resolve(answer("session-1", 1));
        await vi.waitFor(() => expect(mocks.candidateSend).toHaveBeenCalledTimes(1));
        mocks.callbacks[0]?.onIceConnectionStateChange("failed");
        mocks.callbacks[0]?.onIceConnectionStateChange("failed");
        expect(mocks.negotiation).toHaveBeenCalledTimes(1);

        candidate.resolve();
        await start;
        await vi.waitFor(() => expect(mocks.negotiation).toHaveBeenCalledTimes(2));
        expect(mocks.negotiation.mock.calls[1]?.[0].forceIceRestart).toBe(true);
    });

    it("cancels disconnected restart on recovery and starts once after 10 second grace", async () => {
        vi.useFakeTimers();
        mocks.negotiation.mockResolvedValue(answer("session-1", 1));
        const client = createClient();
        await client.start();

        mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
        vi.advanceTimersByTime(9_999);
        mocks.callbacks[0]?.onIceConnectionStateChange("connected");
        vi.advanceTimersByTime(1);
        expect(mocks.negotiation).toHaveBeenCalledTimes(1);

        mocks.negotiation.mockResolvedValueOnce(answer("session-1", 2));
        mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
        mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mocks.negotiation).toHaveBeenCalledTimes(2);
    });

    it("serializes queued and newly collected candidates through one FIFO flight", async () => {
        const initial = deferred<OfferResponse>();
        const firstCandidate = deferred<void>();
        mocks.negotiation.mockReturnValue(initial.promise);
        mocks.candidateSend
            .mockReturnValueOnce(firstCandidate.promise)
            .mockResolvedValue(undefined);
        const client = createClient();
        const start = client.start();
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-1" });
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-2" });

        initial.resolve(answer("session-1", 1));
        await settle();
        expect(mocks.candidateSend).toHaveBeenCalledTimes(1);
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-3" });
        expect(mocks.candidateSend).toHaveBeenCalledTimes(1);

        firstCandidate.resolve();
        await start;
        await settle();
        expect(mocks.candidateSend.mock.calls.map((call) => call[0].candidate?.candidate)).toEqual([
            "candidate-1",
            "candidate-2",
            "candidate-3",
        ]);
    });

    it.each([
        ["update-offer", 404],
        ["update-offer", 410],
        ["candidate", 404],
        ["candidate", 410],
    ] as const)(
        "replaces the bundle for %s %i with previous session, new UUID, and live track",
        async (operation, status) => {
            const audioTrack = createAudioTrack();
            mocks.negotiation.mockResolvedValueOnce(answer("session-1", 1));
            const client = createClient(audioTrack);
            await client.start();

            if (operation === "candidate") {
                mocks.negotiation.mockResolvedValueOnce(answer("session-2", 1));
                mocks.candidateSend.mockRejectedValueOnce(
                    new RtcSignalingHttpError("session lost", { operation, status }),
                );
                mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-lost" });
            } else {
                mocks.negotiation.mockRejectedValueOnce(
                    new RtcSignalingHttpError("session lost", { operation, status }),
                );
                mocks.negotiation.mockResolvedValueOnce(answer("session-2", 1));
                mocks.callbacks[0]?.onIceConnectionStateChange("failed");
            }
            await vi.waitFor(() => expect(mocks.createBundle).toHaveBeenCalledTimes(2));
            expect(rtcConfigManager.getConfig).toHaveBeenCalledOnce();
            expect(mocks.createBundle.mock.calls[1]?.[0]).toMatchObject({
                sincroConfig: refreshed,
            });
            const replacementCallIndex = operation === "candidate" ? 1 : 2;
            await vi.waitFor(() =>
                expect(mocks.negotiation).toHaveBeenCalledTimes(replacementCallIndex + 1),
            );

            expect(mocks.callbacks[0]?.signal.aborted).toBe(true);
            expect(mocks.callbacks[1]?.signal.aborted).toBe(false);
            expect(mocks.closeBundle.mock.calls[0]?.[0].stopSenderTracks).toBe(false);
            expect(mocks.createBundle.mock.calls[1]?.[0].audioTrack).toBe(audioTrack);
            expect(mocks.bundles[1]).not.toBe(mocks.bundles[0]);
            expect(mocks.bundles[1]?.textChannel).not.toBe(mocks.bundles[0]?.textChannel);
            expect(mocks.bundles[1]?.telopChannel).not.toBe(mocks.bundles[0]?.telopChannel);
            expect(audioTrack.readyState).toBe("live");
            expect(mocks.negotiation.mock.calls[replacementCallIndex]?.[0]).toMatchObject({
                identity: {
                    requestId: "00000000-0000-4000-8000-000000000002",
                    revision: 1,
                },
                sincroConfig: refreshed,
                previousSessionId: "session-1",
            });
            if (operation === "candidate") {
                expect(mocks.healthMessages).not.toContain(undefined);
                mocks.callbacks[1]?.sendIceCandidate({ candidate: "candidate-new-bundle" });
                await vi.waitFor(() => expect(mocks.candidateSend).toHaveBeenCalledTimes(2));
                expect(mocks.candidateSend.mock.calls[1]?.[0].sessionId).toBe("session-2");
            }
        },
    );

    it("replaces a disconnected legacy bundle with previous session and a new request ID", async () => {
        const audioTrack = createAudioTrack();
        mocks.negotiation.mockResolvedValueOnce(answer("legacy-session"));
        mocks.negotiation.mockResolvedValueOnce(answer("legacy-session-2"));
        const client = createClient(audioTrack);
        await client.start();

        mocks.callbacks[0]?.onIceConnectionStateChange("failed");
        await vi.waitFor(() => expect(mocks.createBundle).toHaveBeenCalledTimes(2));

        expect(mocks.closeBundle.mock.calls[0]?.[0].stopSenderTracks).toBe(false);
        expect(mocks.createBundle.mock.calls[1]?.[0].audioTrack).toBe(audioTrack);
        expect(mocks.bundles[1]).not.toBe(mocks.bundles[0]);
        expect(mocks.bundles[1]?.textChannel).not.toBe(mocks.bundles[0]?.textChannel);
        expect(mocks.negotiation.mock.calls[1]?.[0]).toMatchObject({
            identity: {
                requestId: "00000000-0000-4000-8000-000000000002",
                revision: 1,
            },
            sincroConfig: refreshed,
            previousSessionId: "legacy-session",
        });
    });

    it.each([
        ["initial-offer", 410],
        ["initial-offer", 400],
        ["update-offer", 409],
        ["update-offer", 413],
    ] as const)(
        "closes and reports terminal %s %i without automatic replacement",
        async (operation, status) => {
            mocks.negotiation.mockRejectedValue(
                new RtcSignalingHttpError("terminal", { operation, status }),
            );
            const client = createClient();
            await client.start();

            expect(mocks.closeBundle).toHaveBeenCalledTimes(1);
            expect(mocks.closeBundle.mock.calls[0]?.[0].stopSenderTracks).toBeUndefined();
            expect(mocks.systemErrors).toHaveLength(1);
            expect(mocks.healthMessages[mocks.healthMessages.length - 1]).toContain("terminal");
            expect(mocks.createBundle).toHaveBeenCalledTimes(1);
        },
    );

    it("turns candidate retry exhaustion into terminal generation failure", async () => {
        mocks.negotiation.mockResolvedValue(answer("session-1", 1));
        mocks.candidateSend.mockRejectedValue(
            new RtcSignalingHttpError("retry exhausted", { operation: "candidate" }),
        );
        const client = createClient();
        await client.start();

        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-1" });
        await vi.waitFor(() => expect(mocks.closeBundle).toHaveBeenCalledTimes(1));

        expect(mocks.systemErrors[0]).toContain("retry exhausted");
        expect(mocks.createBundle).toHaveBeenCalledTimes(1);
    });

    it("closes the generation when an Answer revision fails identity validation", async () => {
        mocks.negotiation.mockResolvedValue(answer("session-1", 2));
        const client = createClient();

        await client.start();

        expect(mocks.closeBundle).toHaveBeenCalledTimes(1);
        expect(mocks.systemErrors[0]).toContain("revision identity mismatch");
        expect(mocks.createBundle).toHaveBeenCalledTimes(1);
    });

    it("stops old callbacks and preserves track replacement against the current bundle", async () => {
        mocks.negotiation.mockResolvedValue(answer("session-1", 1));
        const client = createClient();
        await client.start();
        const replacementTrack = createAudioTrack("replacement");

        await client.replaceAudioTrack(replacementTrack);
        expect(mocks.replaceAudioTrack.mock.calls[0]?.[0].audioTrack).toBe(replacementTrack);
        client.stop();
        expect(mocks.callbacks[0]?.signal.aborted).toBe(true);
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "late-candidate" });
        mocks.callbacks[0]?.onIceConnectionStateChange("failed");
        await settle();

        expect(mocks.closeBundle).toHaveBeenCalledTimes(1);
        expect(mocks.candidateSend).not.toHaveBeenCalled();
        expect(mocks.negotiation).toHaveBeenCalledTimes(1);
    });

    it("候補送信の致命的失敗時に切断猶予タイマーを解除する", async () => {
        vi.useFakeTimers();
        mocks.negotiation.mockResolvedValue(answer("session-1", 1));
        mocks.candidateSend.mockRejectedValue(new Error("terminal"));
        const client = createClient();
        await client.start();
        mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
        expect(vi.getTimerCount()).toBe(1);
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-1" });
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.closeBundle).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("停止後の候補送信失敗を無視する", async () => {
        const candidate = deferred<void>();
        mocks.negotiation.mockResolvedValue(answer("session-1", 1));
        mocks.candidateSend.mockReturnValue(candidate.promise);
        const client = createClient();
        await client.start();
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-1" });
        await settle();
        client.stop();
        mocks.healthMessages.length = 0;
        candidate.reject(new Error("aborted"));
        await settle();
        expect(mocks.closeBundle).toHaveBeenCalledTimes(1);
        expect(mocks.systemErrors).toHaveLength(0);
        expect(mocks.healthMessages).toHaveLength(0);
    });

    it("停止後の候補書き出し完了で接続復帰を通知しない", async () => {
        const initial = deferred<OfferResponse>();
        const candidate = deferred<void>();
        mocks.negotiation.mockReturnValue(initial.promise);
        mocks.candidateSend.mockReturnValue(candidate.promise);
        const client = createClient();
        const start = client.start();
        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-1" });
        initial.resolve(answer("session-1", 1));
        await vi.waitFor(() => expect(mocks.candidateSend).toHaveBeenCalledOnce());
        client.stop();
        candidate.resolve();
        await start;
        expect(mocks.healthMessages).toHaveLength(0);
    });

    it("passes the latest replacement track into a session-loss bundle", async () => {
        mocks.negotiation.mockResolvedValueOnce(answer("session-1", 1));
        mocks.negotiation.mockResolvedValueOnce(answer("session-2", 1));
        mocks.candidateSend.mockRejectedValueOnce(
            new RtcSignalingHttpError("session lost", {
                operation: "candidate",
                status: 404,
            }),
        );
        const client = createClient();
        await client.start();
        const replacementTrack = createAudioTrack("replacement");
        await client.replaceAudioTrack(replacementTrack);

        mocks.callbacks[0]?.sendIceCandidate({ candidate: "candidate-lost" });
        await vi.waitFor(() => expect(mocks.createBundle).toHaveBeenCalledTimes(2));

        expect(mocks.createBundle.mock.calls[1]?.[0].audioTrack).toBe(replacementTrack);
        expect(replacementTrack.readyState).toBe("live");
    });
});

it.each([
    ["echo", "折り返し診断"],
    ["playback", "繰り返し再生"],
])("%sの初回OfferとICE再接続で同じモードを維持する", async (mode, label) => {
    mocks.negotiation.mockResolvedValueOnce(answer("session-echo", 1));
    const client = createClient(createAudioTrack(), mode);
    await client.start();
    expect(mocks.negotiation).toHaveBeenLastCalledWith(expect.objectContaining({ talkMode: mode }));
    mocks.negotiation.mockResolvedValueOnce(answer("session-echo", 2));
    mocks.callbacks[0]?.onIceConnectionStateChange("failed");
    await settle();
    expect(mocks.negotiation).toHaveBeenCalledTimes(2);
    expect(mocks.negotiation).toHaveBeenLastCalledWith(expect.objectContaining({ talkMode: mode }));
    expect(mocks.systemErrors.some((message) => message.includes(label))).toBe(true);
    expect(mocks.systemErrors.some((message) => message.includes("音声認識・合成"))).toBe(false);
    client.stop();
});

it("playback素材不良では再生素材を案内して終了する", async () => {
    mocks.negotiation.mockRejectedValueOnce(
        new RtcSignalingHttpError("unavailable", {
            operation: "initial-offer",
            status: 422,
        }),
    );
    const client = createClient(createAudioTrack(), "playback");
    await client.start();
    expect(mocks.negotiation).toHaveBeenCalledTimes(1);
    expect(mocks.closeBundle).toHaveBeenCalledOnce();
    expect(mocks.healthMessages[mocks.healthMessages.length - 1]).toContain("再生素材");
    expect(mocks.systemErrors[mocks.systemErrors.length - 1]).toContain(
        "voice.opus・synthesis.json",
    );
});

it("接続後の旧改訂候補をすべて送り終えてから更新Offerを作る", async () => {
    const candidate = deferred<void>();
    mocks.negotiation
        .mockResolvedValueOnce(answer("session-1", 1))
        .mockResolvedValueOnce(answer("session-1", 2));
    const client = createClient();
    await client.start();
    mocks.candidateSend.mockReturnValueOnce(candidate.promise);
    mocks.callbacks[0]?.sendIceCandidate({ candidate: "old-a" });
    mocks.callbacks[0]?.sendIceCandidate({ candidate: "old-b" });
    await settle();
    mocks.callbacks[0]?.onIceConnectionStateChange("failed");
    mocks.callbacks[0]?.onIceConnectionStateChange("failed");
    await settle();
    expect(mocks.negotiation).toHaveBeenCalledTimes(1);
    candidate.resolve();
    await vi.waitFor(() => expect(mocks.negotiation).toHaveBeenCalledTimes(2));
    expect(mocks.candidateSend).toHaveBeenCalledTimes(2);
    expect(mocks.candidateSend.mock.invocationCallOrder[1]).toBeLessThan(
        mocks.negotiation.mock.invocationCallOrder[1],
    );
    client.stop();
});

it("初回候補送信中の切断猶予満了を送信完了後に再評価する", async () => {
    vi.useFakeTimers();
    const initial = deferred<OfferResponse>();
    const candidate = deferred<void>();
    mocks.negotiation
        .mockReturnValueOnce(initial.promise)
        .mockResolvedValueOnce(answer("session-1", 2));
    mocks.candidateSend.mockReturnValueOnce(candidate.promise);
    const client = createClient();
    const start = client.start();
    mocks.callbacks[0]?.sendIceCandidate({ candidate: "old" });
    initial.resolve(answer("session-1", 1));
    await vi.advanceTimersByTimeAsync(0);
    mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
    await vi.advanceTimersByTimeAsync(10_000);
    candidate.resolve();
    await start;
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.negotiation).toHaveBeenCalledTimes(2);
    client.stop();
});

it("差し替え待機中の新トラックにもミュートと停止を反映する", async () => {
    const replacement = deferred<void>();
    mocks.replaceAudioTrack.mockReturnValueOnce(replacement.promise);
    const oldTrack = createAudioTrack("old");
    const newTrack = createAudioTrack("new");
    const client = createClient(oldTrack);
    const replace = client.replaceAudioTrack(newTrack);
    client.setMute(true);
    expect(newTrack.enabled).toBe(false);
    client.stop();
    expect(newTrack.stop).toHaveBeenCalledOnce();
    replacement.resolve();
    await replace;
});

it("サーバーセッションの置換時だけ受信状態をリセットする", async () => {
    mocks.negotiation
        .mockResolvedValueOnce(answer("session-1", 1))
        .mockResolvedValueOnce(answer("session-2", 1));
    const client = createClient();
    const reset = vi.fn();
    client.sessionResetCallback = reset;
    await client.start();
    mocks.candidateSend.mockRejectedValueOnce(
        new RtcSignalingHttpError("gone", { operation: "candidate", status: 410 }),
    );
    mocks.callbacks[0]?.sendIceCandidate(null);
    await vi.waitFor(() => expect(mocks.negotiation).toHaveBeenCalledTimes(2));
    expect(reset).toHaveBeenCalledOnce();
    client.stop();
});

it("Answer後も送信待ち候補が64件を超えたら世代を終了する", async () => {
    mocks.negotiation.mockResolvedValueOnce(answer("session-1", 1));
    const client = createClient();
    await client.start();
    const pending = deferred<void>();
    mocks.candidateSend.mockReturnValueOnce(pending.promise);
    mocks.callbacks[0]?.sendIceCandidate({ candidate: "first" });
    await settle();
    for (let index = 1; index <= 64; index += 1) {
        mocks.callbacks[0]?.sendIceCandidate({ candidate: `candidate-${index}` });
    }
    expect(mocks.systemErrors).toHaveLength(1);
    expect(mocks.systemErrors[0]).toContain("queue overflow");
    expect(mocks.closeBundle).toHaveBeenCalledOnce();
    pending.resolve();
    await settle();
    expect(mocks.candidateSend).toHaveBeenCalledOnce();
});

function connection(state: RTCPeerConnectionState, index = 0): void {
    const bundle = mocks.bundles[index];
    if (!bundle) throw new Error("Missing bundle");
    bundle.peerConnection.connectionState = state;
    mocks.callbacks[index]?.onConnectionStateChange(state);
}

it.each(["before-answer", "during-flush", "after-flush"])(
    "%sの接続全体失敗をICE成功や交渉完了で解除しない",
    async (timing) => {
        const initial = deferred<OfferResponse>();
        const candidate = deferred<void>();
        mocks.negotiation.mockReturnValue(initial.promise);
        mocks.candidateSend.mockReturnValue(candidate.promise);
        const client = createClient();
        const start = client.start();
        mocks.callbacks[0]?.sendIceCandidate(null);
        if (timing === "before-answer") connection("failed");
        initial.resolve(answer("session-1", 1));
        await vi.waitFor(() => expect(mocks.candidateSend).toHaveBeenCalledOnce());
        if (timing === "during-flush") connection("failed");
        candidate.resolve();
        await start;
        if (timing === "after-flush") connection("failed");
        mocks.callbacks[0]?.onIceConnectionStateChange("connected");
        mocks.callbacks[0]?.onIceConnectionStateChange("completed");
        mocks.callbacks[0]?.onConnectionStateChange("connected");
        expect(mocks.healthMessages).toHaveLength(1);
        expect(mocks.healthMessages[0]).toContain("失敗");
        expect(mocks.negotiation).toHaveBeenCalledOnce();
        connection("connected");
        expect(mocks.healthMessages).toHaveLength(2);
        expect(mocks.healthMessages[1]).toBeUndefined();
        client.stop();
        mocks.healthMessages.length = 0;
        connection("failed");
        connection("connected");
        expect(mocks.healthMessages).toEqual([]);
    },
);

it("接続全体が先に成功しても交渉完了時に現在の失敗を解除しない", async () => {
    const initial = deferred<OfferResponse>();
    mocks.negotiation.mockReturnValue(initial.promise);
    const client = createClient();
    const start = client.start();
    connection("connected");
    expect(mocks.healthMessages).toEqual([undefined]);
    connection("failed");
    initial.resolve(answer("session-1", 1));
    await start;
    expect(mocks.healthMessages).toHaveLength(2);
    expect(mocks.healthMessages[1]).toContain("失敗");
    client.stop();
});

it("世代置換後に旧接続の成功・失敗を受理しない", async () => {
    mocks.negotiation
        .mockResolvedValueOnce(answer("session-1", 1))
        .mockResolvedValueOnce(answer("session-2", 1));
    const client = createClient();
    await client.start();
    mocks.candidateSend.mockRejectedValueOnce(
        new RtcSignalingHttpError("gone", { operation: "candidate", status: 410 }),
    );
    mocks.callbacks[0]?.sendIceCandidate(null);
    await vi.waitFor(() => expect(mocks.createBundle).toHaveBeenCalledTimes(2));
    mocks.healthMessages.length = 0;
    connection("failed");
    connection("connected");
    expect(mocks.healthMessages).toEqual([]);
    connection("connected", 1);
    expect(mocks.healthMessages).toEqual([undefined]);
    client.stop();
});

async function pendingReplacement(mode = "sincro") {
    const request = deferred<SincroRTCConfig>();
    vi.mocked(rtcConfigManager.getConfig).mockReturnValueOnce(request.promise);
    const track = createAudioTrack();
    const client = createClient(track, mode);
    const failed = vi.fn();
    client.replacementFailedCallback = failed;
    mocks.negotiation.mockResolvedValueOnce(answer("old", 1));
    await client.start();
    mocks.candidateSend.mockRejectedValueOnce(
        new RtcSignalingHttpError("gone", { operation: "candidate", status: 410 }),
    );
    mocks.callbacks[0].sendIceCandidate(null);
    await vi.waitFor(() => expect(rtcConfigManager.getConfig).toHaveBeenCalledOnce());
    return { request, track, client, failed };
}

it.each(["未提供", "取得失敗"])("置換時の%sで初回Offerを抑止し音声を返す", async (reason) => {
    const { request, track, failed } = await pendingReplacement();
    if (reason === "未提供") request.resolve(refreshed);
    else request.reject(new Error("offline"));
    await settle();
    expect(failed).toHaveBeenCalledWith(
        expect.stringContaining(reason === "未提供" ? "キャラクターと話す" : "接続設定"),
        track,
    );
    expect(track.stop).not.toHaveBeenCalled();
    expect(mocks.createBundle).toHaveBeenCalledOnce();
    expect(mocks.negotiation).toHaveBeenCalledOnce();
});
it.each([true, false])(
    "置換待ちに停止した後は設定取得の成功=%sにかかわらず接続も通知もしない",
    async (success) => {
        const { request, client, failed } = await pendingReplacement("chat");
        client.stop();
        if (success) request.resolve(refreshed);
        else request.reject(new Error("offline"));
        await settle();
        expect(failed).not.toHaveBeenCalled();
        expect(mocks.createBundle).toHaveBeenCalledOnce();
        expect(mocks.negotiation).toHaveBeenCalledOnce();
        expect(mocks.healthMessages).toEqual([]);
    },
);
it.each(["chat", "echo", "playback"])(
    "置換待ちに切り替えたマイクを%sの新接続に渡す",
    async (mode) => {
        const { request, client } = await pendingReplacement(mode);
        const next = createAudioTrack("latest");
        client.setMute(true);
        await client.replaceAudioTrack(next);
        expect(mocks.replaceAudioTrack).not.toHaveBeenCalled();
        mocks.negotiation.mockResolvedValueOnce(answer("next", 1));
        request.resolve(refreshed);
        await vi.waitFor(() => expect(mocks.createBundle).toHaveBeenCalledTimes(2));
        expect(mocks.callbacks[1].audioTrack).toBe(next);
        expect(next.enabled).toBe(false);
        expect(mocks.negotiation.mock.calls[1][0]).toMatchObject({
            talkMode: mode,
            sincroConfig: refreshed,
        });
    },
);

it("更新Offerが410なら共有設定を再取得し、利用可能な候補だけを設定画面に返す", async () => {
    vi.mocked(rtcConfigManager.getConfig).mockRestore();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(refreshed))));
    const client = createClient(createAudioTrack(), "sincro");
    const failed = vi.fn();
    client.replacementFailedCallback = failed;
    mocks.negotiation
        .mockResolvedValueOnce(answer("old", 1))
        .mockRejectedValueOnce(
            new RtcSignalingHttpError("gone", { operation: "update-offer", status: 410 }),
        );
    await client.start();
    mocks.callbacks[0].onIceConnectionStateChange("failed");
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledWith(
        "/api/v1/RTCSignalingServer/config.json",
        expect.objectContaining({ cache: "no-store" }),
    );
    expect(rtcConfigManager.getModes()).toEqual(["chat"]);
    expect(mocks.negotiation).toHaveBeenCalledTimes(2);
    expect(mocks.createBundle).toHaveBeenCalledOnce();
});

it("翻訳エラーは状態を維持したまま接続を終了し、ICEから再接続しない", async () => {
    mocks.negotiation.mockResolvedValueOnce(answer("translate-1", 1));
    const client = createClient(createAudioTrack(), "translate");
    await client.start();
    mocks.callbacks[0]?.onTranslateEvent?.({
        type: "translate_status",
        status: "error",
        code: "translator_busy",
    });
    expect(mocks.callbacks[0]?.signal.aborted).toBe(true);
    expect(mocks.closeBundle).toHaveBeenCalledOnce();
    mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
    mocks.callbacks[0]?.onIceConnectionStateChange("failed");
    await settle();
    expect(TalkManager.getManager().getTranslateSnapshot()).toMatchObject({
        phase: "error",
        error: "translator_busy",
    });
    expect(mocks.negotiation).toHaveBeenCalledOnce();
    expect(mocks.createBundle).toHaveBeenCalledOnce();
});

it.each([404, 410])("翻訳の候補送信エラー %i では新bundleを生成しない", async (status) => {
    mocks.negotiation.mockResolvedValueOnce(answer("translate-1", 1));
    const client = createClient(createAudioTrack(), "translate");
    await client.start();
    mocks.candidateSend.mockRejectedValueOnce(
        new RtcSignalingHttpError("lost", { operation: "candidate", status }),
    );
    mocks.callbacks[0]?.sendIceCandidate({ candidate: "lost" });
    await vi.waitFor(() => expect(mocks.callbacks[0]?.signal.aborted).toBe(true));
    expect(mocks.createBundle).toHaveBeenCalledOnce();
    expect(mocks.negotiation).toHaveBeenCalledOnce();
    expect(TalkManager.getManager().getTranslateSnapshot().phase).toBe("error");
});

it("翻訳完了通知後の切断は末尾再生待機を妨げない", async () => {
    mocks.negotiation.mockResolvedValueOnce(answer("translate-1", 1));
    const client = createClient(createAudioTrack(), "translate");
    await client.start();
    mocks.callbacks[0]?.onTranslateEvent?.({ type: "translate_status", status: "done" });
    mocks.callbacks[0]?.onIceConnectionStateChange("disconnected");
    expect(TalkManager.getManager().getTranslateSnapshot().phase).toBe("done");
    expect(mocks.negotiation).toHaveBeenCalledOnce();
    client.stop();
});
