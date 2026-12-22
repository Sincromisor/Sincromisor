import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { createDefaultSincroAppSettingsSnapshot } from "../../../../../app/settings/sincroAppSettingsDefaults";
import { CustomVoiceSampleField, TranslateSettingsFields } from "../translateSettingsFields";

it("翻訳方向と声色を選べ、カスタムだけ見本操作を表示する", () => {
    for (const preset of ["self", "female", "male", "custom"]) {
        const parsed = createDefaultSincroAppSettingsSnapshot();
        if (preset !== "self" && preset !== "female" && preset !== "male" && preset !== "custom")
            continue;
        const html = renderToStaticMarkup(
            <TranslateSettingsFields
                settings={{ ...parsed, translateVoicePreset: preset }}
                apply={() => {}}
            />,
        );
        expect(html).toContain("日本語 → 英語");
        expect(html).toContain("女性の声");
        expect(html.includes('type="file"')).toBe(preset === "custom");
        expect(html.includes("クリア")).toBe(preset === "custom");
    }
});

it("変換エラーを入力に関連付け、保存済みの見本はクリアできる", () => {
    const callbacks = { changeFile: async () => {}, clear: async () => {} };
    const error = renderToStaticMarkup(
        <CustomVoiceSampleField
            id="voice"
            busy={false}
            saved={true}
            error="変換エラー"
            {...callbacks}
        />,
    );
    expect(error).toContain('aria-invalid="true"');
    expect(error).toContain('role="alert"');
    expect(error).toMatch(/<button(?![^>]*disabled)[^>]*>クリア<\/button>/);
    const cleared = renderToStaticMarkup(
        <CustomVoiceSampleField id="voice" busy={false} saved={false} error="" {...callbacks} />,
    );
    expect(cleared).toContain("音声ファイルを選んでください");
    expect(cleared).toMatch(/<button[^>]*disabled[^>]*>クリア<\/button>/);
});
