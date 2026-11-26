import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hasJapaneseText } from "../lib.mjs";

describe("タスク名の言語境界", () => {
    test("日本語を含む名前だけを受け入れる", () => {
        assert.equal(hasJapaneseText("WebRTC接続を修正"), true);
        assert.equal(hasJapaneseText("Fix WebRTC connection"), false);
    });
});
