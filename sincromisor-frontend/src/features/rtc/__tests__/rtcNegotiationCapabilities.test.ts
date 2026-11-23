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
