import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
    createDefaultSincroAppSettingsSnapshot,
    createDefaultSincroAppSettingsUiState,
} from "../../../../../app/settings/sincroAppSettingsDefaults";
import { rtcConfigManager } from "../../../../rtc/sincroRtcConfigManager";
import { TalkModeField } from "../textSettingsFields";

it("体験の選択欄は音声診断だけに固有情報を関連付ける", () => {
    for (const talkMode of ["chat", "sincro", "echo", "playback"]) {
        const html = renderToStaticMarkup(
            <TalkModeField
                settings={{ ...createDefaultSincroAppSettingsSnapshot(), talkMode }}
                uiState={createDefaultSincroAppSettingsUiState()}
                onTalkModeChange={() => {}}
            />,
        );
        expect(html.includes("aria-describedby")).toBe(
            talkMode === "echo" || talkMode === "playback",
        );
        expect(html).not.toContain("再接続");
        expect(html.match(/checked=""/g)).toHaveLength(1);
        expect(html.includes('open=""')).toBe(talkMode === "echo" || talkMode === "playback");
        expect(html).toContain("<summary>音声診断");
        if (talkMode === "echo") expect(html).toContain("自動ミュート無効");
        if (talkMode === "playback") expect(html).toContain("VOICEVOX:ずんだもん");
    }
});

it("未提供の翻訳を選択済みでも理由を表示して他の体験へ変更できる", () => {
    const modes = vi.spyOn(rtcConfigManager, "getModes").mockReturnValue(["chat"]);
    try {
        const html = renderToStaticMarkup(
            <TalkModeField
                settings={{ ...createDefaultSincroAppSettingsSnapshot(), talkMode: "translate" }}
                uiState={createDefaultSincroAppSettingsUiState()}
                onTalkModeChange={() => {}}
            />,
        );
        expect(html).toContain("この配置では「リアルタイム音声翻訳」を利用できません。");
        expect(html).toMatch(
            /<input[^>]*disabled[^>]*value="translate"|<input[^>]*value="translate"[^>]*disabled/,
        );
    } finally {
        modes.mockRestore();
    }
});
