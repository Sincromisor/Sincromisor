import { afterEach, expect, it, vi } from "vitest";
import { negotiateRtcSession } from "../rtcNegotiation";
import { rtcConfigManager } from "../sincroRtcConfigManager";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it.each([undefined, "old-session"])(
    "新規Offerの配置拒否で設定だけを再取得する（置換元=%s）",
    async (previousSessionId) => {
        const config = {
            authMode: "disabled",
            offerURL: "/offer",
            candidateURL: "/candidate",
            iceServers: [],
            conversationModes: ["chat"],
        };
        const request = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 422 }))
            .mockResolvedValueOnce(Response.json(config));
        vi.stubGlobal("fetch", request);
        const description = { type: "offer", sdp: "sdp" };
        vi.stubGlobal(
            "RTCPeerConnection",
            class {
                createOffer = async () => description;
                setLocalDescription = vi.fn();
                localDescription = description;
            },
        );
        await expect(
            negotiateRtcSession({
                identity: { requestId: "id", revision: 1 },
                previousSessionId,
                forceIceRestart: false,
                logger: { addRtcEventLog: vi.fn(), answerSDP: vi.fn(), offerSDP: vi.fn() },
                peerConnection: new RTCPeerConnection(),
                sincroConfig: config,
                talkMode: "sincro",
            }),
        ).rejects.toThrow("「キャラクターになる」を利用できません");
        await vi.waitFor(() => expect(rtcConfigManager.getModes()).toEqual(["chat"]));
        expect(request).toHaveBeenCalledTimes(2);
    },
);

it("翻訳初回Offerだけに見本を載せる", async () => {
    const request = vi
        .fn<typeof fetch>()
        .mockImplementation(async () =>
            Response.json({ type: "answer", sdp: "answer", session_id: "session" }),
        );
    vi.stubGlobal("fetch", request);
    vi.stubGlobal(
        "RTCPeerConnection",
        class {
            createOffer = async () => ({ type: "offer", sdp: "sdp" });
            setLocalDescription = vi.fn();
            setRemoteDescription = vi.fn();
            localDescription = { type: "offer", sdp: "sdp" };
        },
    );
    const sample = btoa("a".repeat(32000));
    for (const sessionId of [undefined, "session"]) {
        await negotiateRtcSession({
            forceIceRestart: sessionId !== undefined,
            identity: { requestId: "id", revision: sessionId ? 2 : 1, sessionId },
            logger: { addRtcEventLog: vi.fn(), answerSDP: vi.fn(), offerSDP: vi.fn() },
            peerConnection: new RTCPeerConnection(),
            sincroConfig: { offerURL: "/offer" },
            talkMode: "translate",
            translate: { direction: "ja2en", voice_preset: "female", voice_sample: sample },
        });
    }
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
        translate: { direction: "ja2en", voice_preset: "female", voice_sample: sample },
    });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty("translate");
});
