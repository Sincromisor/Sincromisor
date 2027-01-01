import { describe, expect, it } from "vitest";

import initialAnswerFixture from "../../../../../sincromisor-server/sincro-rtc/internal/signaling/testdata/initial_offer_answer.json?raw";
import updateAnswerFixture from "../../../../../sincromisor-server/sincro-rtc/internal/signaling/testdata/update_offer_answer.json?raw";
import {
    parseChatMessagePayload,
    parseIceCandidateResponse,
    parseOfferResponse,
    parseSincroRTCConfig,
    parseTelopChannelPayload,
    parseTextChannelPayload,
    usesAudioLipSync,
} from "../rtcBoundarySchema";

import { checkReplacement } from "../rtcReplacementConfig";

it("旧設定はモーラを使い、通常会話で再生経路が変わる置換だけを拒否する", async () => {
    const previous = parseSincroRTCConfig({
        authMode: "disabled",
        offerURL: "/",
        candidateURL: "/",
        conversationModes: ["chat", "sincro", "translate"],
        iceServers: [],
    });
    const audio = parseSincroRTCConfig({ ...previous, lipSyncSource: "audio" });
    const manager = { getConfig: async () => audio };
    for (const mode of ["chat", "sincro"]) {
        expect(usesAudioLipSync(mode, previous.lipSyncSource)).toBe(false);
        expect(await checkReplacement(manager, mode, previous)).toHaveProperty("reason");
        expect(await checkReplacement(manager, mode, audio)).toEqual({ config: audio });
    }
    expect(await checkReplacement(manager, "translate", previous)).toEqual({
        config: audio,
    });
    expect(usesAudioLipSync("echo", "audio")).toBe(false);
    expect(() => parseSincroRTCConfig({ ...previous, lipSyncSource: "invalid" })).toThrow();
});
describe("parseSincroRTCConfig", () => {
    it("accepts single and multiple ICE server URLs", () => {
        const config = parseSincroRTCConfig({
            authMode: "disabled",
            offerURL: "/api/v1/RTCSignalingServer/offer",
            candidateURL: "/api/v1/RTCSignalingServer/candidate",
            conversationModes: ["chat", "sincro"],
            iceServers: [
                { urls: "stun:stun.example.test:3478" },
                {
                    urls: ["turn:turn-a.example.test:3478", "turn:turn-b.example.test:3478"],
                    username: "rtc-user",
                    credential: "rtc-credential",
                },
            ],
        });

        expect(config.iceServers).toHaveLength(2);
        expect(config.iceServers[1]?.urls).toEqual([
            "turn:turn-a.example.test:3478",
            "turn:turn-b.example.test:3478",
        ]);
    });

    it("rejects malformed RTC config payloads", () => {
        expect(() =>
            parseSincroRTCConfig({
                offerURL: "/api/v1/RTCSignalingServer/offer",
                candidateURL: "/api/v1/RTCSignalingServer/candidate",
            }),
        ).toThrow();
    });
});

describe("parseOfferResponse", () => {
    it("parses the shared Go signaling Answer fixtures", () => {
        expect(parseOfferResponse(JSON.parse(initialAnswerFixture)).offer_revision).toBe(1);
        expect(parseOfferResponse(JSON.parse(updateAnswerFixture)).offer_revision).toBe(2);
    });

    it("accepts WebRTC answer payloads", () => {
        expect(
            parseOfferResponse({
                sdp: "v=0",
                type: "answer",
                session_id: "session-1",
                offer_revision: 1,
            }),
        ).toEqual({
            sdp: "v=0",
            type: "answer",
            session_id: "session-1",
            offer_revision: 1,
        });
    });

    it("accepts a revision-less initial legacy Answer", () => {
        expect(
            parseOfferResponse({
                sdp: "v=0",
                type: "answer",
                session_id: "legacy-session",
            }),
        ).toEqual({
            sdp: "v=0",
            type: "answer",
            session_id: "legacy-session",
        });
    });

    it("rejects unsupported SDP response types", () => {
        expect(() =>
            parseOfferResponse({
                sdp: "v=0",
                type: "rollback",
                session_id: "session-1",
            }),
        ).toThrow();
    });
});

describe("parseIceCandidateResponse", () => {
    it("accepts optional status and reason fields", () => {
        expect(parseIceCandidateResponse({})).toEqual({});
        expect(parseIceCandidateResponse({ status: false, reason: "candidate rejected" })).toEqual({
            status: false,
            reason: "candidate rejected",
        });
    });
});

describe("parseChatMessagePayload", () => {
    it("normalizes null expression_code to undefined at the DataChannel boundary", () => {
        const message = parseChatMessagePayload(
            JSON.stringify({
                message_id: "message-1",
                message_type: "chat",
                speaker_id: "assistant",
                speaker_name: "Assistant",
                speech_id: 10,
                expression_code: null,
                message: "hello",
                created_at: 1_775_373_600,
            }),
        );

        expect(message.expression_code).toBeUndefined();
        expect(message.message).toBe("hello");
    });
});

describe("parseTelopChannelPayload", () => {
    it("accepts telop segment payloads", () => {
        expect(
            parseTelopChannelPayload(
                JSON.stringify({
                    speech_id: 10,
                    timestamp: 120,
                    message: "hello",
                    vowel: "a",
                    text: "h",
                    length: 1,
                    new_text: true,
                }),
            ),
        ).toEqual({
            speech_id: 10,
            timestamp: 120,
            message: "hello",
            vowel: "a",
            text: "h",
            length: 1,
            new_text: true,
        });
    });

    it("rejects non-boolean new_text values", () => {
        expect(() =>
            parseTelopChannelPayload(
                JSON.stringify({
                    speech_id: 10,
                    timestamp: 120,
                    message: "hello",
                    vowel: "a",
                    text: "h",
                    length: 1,
                    new_text: "true",
                }),
            ),
        ).toThrow();
    });
});

it("翻訳モードとpasskey認証モードの提供を受理する", () => {
    const parsed = parseSincroRTCConfig({
        authMode: "passkey",
        offerURL: "/offer",
        candidateURL: "/candidate",
        iceServers: [],
        conversationModes: ["translate"],
    });
    expect(parsed.conversationModes).toEqual(["translate"]);
    expect(parsed.authMode).toBe("passkey");
});

it("未知のauthModeまたは欠落を拒否する", () => {
    expect(() =>
        parseSincroRTCConfig({
            authMode: "unknown",
            offerURL: "/offer",
            candidateURL: "/candidate",
            iceServers: [],
            conversationModes: ["chat"],
        }),
    ).toThrow();
    expect(() =>
        parseSincroRTCConfig({
            offerURL: "/offer",
            candidateURL: "/candidate",
            iceServers: [],
            conversationModes: ["chat"],
        }),
    ).toThrow();
});

describe("parseTextChannelPayload", () => {
    it("speech_cancelled 制御通知をチャット本文と区別して受理する", () => {
        expect(
            parseTextChannelPayload(
                JSON.stringify({
                    type: "speech_cancelled",
                    speech_id: 3,
                    reason: "barge_in",
                }),
            ),
        ).toEqual({
            kind: "speech_cancelled",
            message: {
                type: "speech_cancelled",
                speech_id: 3,
                reason: "barge_in",
            },
        });
    });

    it("未知の reason や負の speech_id の speech_cancelled を拒否する", () => {
        expect(() =>
            parseTextChannelPayload(
                JSON.stringify({
                    type: "speech_cancelled",
                    speech_id: -1,
                    reason: "barge_in",
                }),
            ),
        ).toThrow();
        expect(() =>
            parseTextChannelPayload(
                JSON.stringify({
                    type: "speech_cancelled",
                    speech_id: 1,
                    reason: "unknown",
                }),
            ),
        ).toThrow();
    });
});
