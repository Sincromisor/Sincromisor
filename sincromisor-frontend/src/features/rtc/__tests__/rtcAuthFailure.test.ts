import { describe, expect, it, vi } from "vitest";
import {
    classifyRtcSignalingFailure,
    isRtcAuthFailure,
    type RtcSignalingAuthFailure,
    subscribeRtcAuthFailure,
} from "../rtcAuthFailure";
import { postRtcSignalingJson, RtcSignalingHttpError } from "../rtcSignalingHttp";
import { buildRtcTerminalFailureMessage } from "../rtcTalkModeMessages";

describe("RTC signaling 401/403 non-retry and auth failure classification", () => {
    it.each([
        {
            status: 401 as const,
            kind: "unauthenticated" as const,
            operation: "initial-offer" as const,
        },
        { status: 403 as const, kind: "forbidden" as const, operation: "candidate" as const },
    ])(
        "HTTP $status は再試行せず認証・認可失敗として分類・通知する",
        async ({ status, kind, operation }) => {
            const received: RtcSignalingAuthFailure[] = [];
            const unsubscribe = subscribeRtcAuthFailure((failure) => received.push(failure));
            const fetchMock = vi
                .fn<typeof fetch>()
                .mockResolvedValue(new Response(JSON.stringify({ detail: "denied" }), { status }));

            try {
                await postRtcSignalingJson({
                    body: JSON.stringify({ sdp: "v=0" }),
                    fetch: fetchMock,
                    operation,
                    url: "/api/v1/RTCSignalingServer/offer",
                });
                expect.unreachable("postRtcSignalingJson must reject on 401/403");
            } catch (error) {
                expect(error).toBeInstanceOf(RtcSignalingHttpError);
                expect(classifyRtcSignalingFailure(error)).toBe(kind);
                expect(isRtcAuthFailure(error)).toBe(true);
                const msg = buildRtcTerminalFailureMessage("chat", error);
                if (status === 401) {
                    expect(msg).toContain("/auth/");
                } else {
                    expect(msg).toContain("権限");
                }
            } finally {
                unsubscribe();
            }

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock).toHaveBeenCalledWith(
                "/api/v1/RTCSignalingServer/offer",
                expect.objectContaining({ credentials: "same-origin" }),
            );
            expect(received).toEqual([{ operation, status }]);
        },
    );

    it("echo / playback の 403 失敗では管理者専用である旨の日本語案内を返す", () => {
        const forbidden = new RtcSignalingHttpError("RTC signaling failed: 403 Forbidden", {
            operation: "initial-offer",
            status: 403,
        });
        expect(buildRtcTerminalFailureMessage("echo", forbidden)).toContain("管理者（admin）専用");
        expect(buildRtcTerminalFailureMessage("playback", forbidden)).toContain(
            "管理者（admin）専用",
        );
    });
});
