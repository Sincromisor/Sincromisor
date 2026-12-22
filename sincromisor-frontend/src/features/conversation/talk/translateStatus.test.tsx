import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TranslateStatusView } from "./translateStatus";

it("遅延時と終了待機中は状態を示し、終了要求を重複させない", () => {
    const html = renderToStaticMarkup(
        <TranslateStatusView
            snapshot={{ phase: "finishing", late: true, text: "" }}
            failed={false}
            finish={() => {}}
        />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("翻訳が遅れています");
    expect(html).toContain("話し終えて終了");
    expect(html).toContain('disabled=""');
});
it("翻訳エラーは alert で表示する", () => {
    expect(
        renderToStaticMarkup(
            <TranslateStatusView
                snapshot={{ phase: "error", late: false, text: "", error: "engine_error" }}
                failed={false}
                finish={() => {}}
            />,
        ),
    ).toContain('role="alert"');
});
