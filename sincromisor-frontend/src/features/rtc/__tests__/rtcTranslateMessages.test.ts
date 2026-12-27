import { expect, it, vi } from "vitest";
import {
    handleRtcConnectionState,
    handleRtcIceConnectionState,
} from "../rtcConnectionStateHandler";
import {
    buildRtcStartSystemMessage,
    buildRtcStopSystemMessage,
    buildRtcTerminalFailureMessage,
} from "../rtcTalkModeMessages";

it("翻訳の接続・停止・失敗案内をリアルタイム音声翻訳と表示する", () => {
    const service = { writeSystemMessage: vi.fn(), writeErrorMessage: vi.fn() };
    handleRtcConnectionState({
        state: "connected",
        talkMode: "translate",
        chatMessageService: service,
        rtcHealthCallback: vi.fn(),
    });
    expect(service.writeSystemMessage).toHaveBeenCalledWith("リアルタイム音声翻訳に接続しました。");
    handleRtcIceConnectionState({
        state: "checking",
        talkMode: "translate",
        chatMessageService: service,
        captureIceFailureDiagnostics: vi.fn(),
        onDisconnected: vi.fn(),
        onFailed: vi.fn(),
        onRecovered: vi.fn(),
        rtcHealthCallback: vi.fn(),
    });
    expect(service.writeSystemMessage).toHaveBeenLastCalledWith(
        "リアルタイム音声翻訳への接続を確認しています。",
    );
    expect(buildRtcStartSystemMessage("translate")).toContain("リアルタイム音声翻訳");
    expect(buildRtcStopSystemMessage("translate")).toContain("リアルタイム音声翻訳");
    expect(buildRtcTerminalFailureMessage("translate", new Error("test"))).toContain(
        "リアルタイム音声翻訳",
    );
});
