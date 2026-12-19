import { expect, it } from "vitest";
import { normalizeTranslateOffer, parseTranslateEvent } from "./translateTypes";

it("初回Offerの声色を正規化する", () => {
    const sample = btoa("a".repeat(32000));
    expect(normalizeTranslateOffer()).toEqual({ direction: "ja2en", voice_preset: "self" });
    expect(normalizeTranslateOffer({ direction: "en2ja", voice_sample: sample })).toEqual({
        direction: "en2ja",
        voice_preset: "custom",
        voice_sample: sample,
    });
    expect(() =>
        normalizeTranslateOffer({ direction: "ja2en", voice_preset: "self", voice_sample: sample }),
    ).toThrow();
    expect(() => normalizeTranslateOffer({ direction: "ja2en", voice_preset: "female" })).toThrow();
});
it("翻訳イベントの空白と固定状態を検証する", () => {
    expect(parseTranslateEvent('{"type":"translate_text","sequence":1,"text":" world"}')).toEqual({
        type: "translate_text",
        sequence: 1,
        text: " world",
    });
    expect(() => parseTranslateEvent('{"type":"translate_status","status":"late"}')).toThrow();
    expect(() =>
        parseTranslateEvent('{"type":"translate_status","status":"error","code":"private text"}'),
    ).toThrow("Invalid translate payload.");
    expect(parseTranslateEvent('{"type":"translate_finish"}')).toEqual({
        type: "translate_finish",
    });
});
