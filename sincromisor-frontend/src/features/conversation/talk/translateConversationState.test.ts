import { expect, it } from "vitest";
import { TalkTelopSegmentBuffer } from "./talkTelopSegmentBuffer";
import { TranslateConversationState } from "./translateConversationState";

it("訳文の空白と日本語の連結を保ち、話し終えと遅延を管理する", () => {
    const state = new TranslateConversationState();
    const buffer = new TalkTelopSegmentBuffer();
    state.accept({ type: "translate_status", status: "ready" });
    for (const [index, text] of ["Hello", " world", "こんにちは", "世界"].entries()) {
        const increment = state.accept({ type: "translate_text", sequence: index + 1, text });
        if (increment !== undefined) buffer.appendChar(1, 0, increment);
    }
    expect(buffer.snapshot()[0].text).toBe("Hello worldこんにちは世界");
    expect(state.snapshot().text).toBe("Hello worldこんにちは世界");
    state.accept({ type: "translate_finish" });
    state.accept({ type: "translate_status", status: "late", late: true });
    expect(state.snapshot()).toMatchObject({ phase: "finishing", late: true });
    state.accept({ type: "translate_status", status: "done" });
    expect(state.snapshot()).toMatchObject({ phase: "done", late: false });
    state.reset();
    state.accept({ type: "translate_status", status: "error", code: "translator_busy" });
    expect(state.snapshot()).toMatchObject({ phase: "error", error: "translator_busy" });
});
