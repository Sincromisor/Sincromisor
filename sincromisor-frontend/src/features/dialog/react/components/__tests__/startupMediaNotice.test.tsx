import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { createDefaultSincroAppSettingsSnapshot } from "../../../../../app/settings/sincroAppSettingsDefaults";
import { StartupMediaNotice } from "../startupMediaNotice";

it("通常体験だけ認識データの保存を示し、詳細の保存先を区別する", () => {
    for (const talkMode of ["chat", "sincro", "echo", "playback"]) {
        const html = renderToStaticMarkup(
            <StartupMediaNotice
                settings={{ ...createDefaultSincroAppSettingsSnapshot(), talkMode }}
            />,
        );
        expect(html).toContain("音声を接続先のサーバーに送信します。");
        expect(
            html.includes("サーバーの設定によっては、録音データと音声認識の結果が保存されます。"),
        ).toBe(talkMode === "chat" || talkMode === "sincro");
        expect(html.includes("会話履歴もサーバーに保存します。")).toBe(talkMode === "chat");
        expect(html).toContain("VRMや個人背景のファイルはサーバーへ送りません");
    }
});
