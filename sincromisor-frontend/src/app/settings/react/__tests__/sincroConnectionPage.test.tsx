import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { rtcConfigManager } from "../../../../features/rtc/sincroRtcConfigManager";
import { ConnectionSettingsPage } from "../sincroConnectionPage";
import {
    defaultSincroPanelSettings,
    defaultSincroPanelStartupSettingsStatus,
} from "../sincroPanelDefaults";

it("RTC準備失敗中は理由を表示し、選択済みモードの再試行を許可する", () => {
    const markup = renderToStaticMarkup(
        <ConnectionSettingsPage
            panelState={{
                settings: defaultSincroPanelSettings,
                connectionState: {
                    value: "rtc_start_failed",
                    detail: "接続設定を取得できませんでした。",
                },
                lifecycleState: "running",
                hasActiveController: true,
                startupSettingsStatus: defaultSincroPanelStartupSettingsStatus,
                startAction: vi.fn(),
                stopAction: vi.fn(),
            }}
        />,
    );
    expect(markup).toContain("接続を開始できません");
    expect(markup).toContain("接続設定を取得できませんでした。");
    expect(markup).not.toContain("停止して再開");
    expect(markup).toMatch(/<button(?![^>]*disabled)[^>]*>接続を再試行<\/button>/);
});

it("未提供モードでは再試行を無効にし、提供対象を選び直すと有効にする", () => {
    const modes = vi.spyOn(rtcConfigManager, "getModes").mockReturnValue(["chat"]);
    try {
        const props = {
            connectionState: { value: "rtc_start_failed", detail: "提供対象外" } as const,
            lifecycleState: "running" as const,
            hasActiveController: true,
            startupSettingsStatus: defaultSincroPanelStartupSettingsStatus,
            startAction: vi.fn(),
            stopAction: vi.fn(),
        };
        const render = (talkMode: string) =>
            renderToStaticMarkup(
                <ConnectionSettingsPage
                    panelState={{ ...props, settings: { ...defaultSincroPanelSettings, talkMode } }}
                />,
            );
        expect(render("translate")).toMatch(/<button[^>]*disabled[^>]*>接続を再試行<\/button>/);
        expect(render("sincro")).toMatch(/<button[^>]*disabled[^>]*>接続を再試行<\/button>/);
        expect(render("chat")).toMatch(/<button(?![^>]*disabled)[^>]*>接続を再試行<\/button>/);
    } finally {
        modes.mockRestore();
    }
});
