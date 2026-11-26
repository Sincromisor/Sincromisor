import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { atomicWrite } from "../gate.mjs";

describe("atomicWrite", () => {
    let dir;
    const dirs = [];

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), "gate-atomic-"));
        dirs.push(dir);
    });

    afterEach(() => {
        for (const d of dirs.splice(0)) {
            try {
                rmSync(d, { recursive: true, force: true });
            } catch {
                // 一時ディレクトリ削除時の競合エラーは無視する。
            }
        }
    });

    test("書き込み後にファイルが完全な内容として読める（JSON も round-trip する）", () => {
        const dst = path.join(dir, "abc123.json");
        const payload = JSON.stringify({ step: "test", code: 0, ts: "2026-06-17T00:00:00.000Z" });
        atomicWrite(dst, payload);
        const read = readFileSync(dst, "utf8");
        assert.equal(read, payload);
        assert.equal(JSON.parse(read).code, 0);
    });

    test("確定後に .tmp 残骸が残らない（rename で消費される）", () => {
        const dst = path.join(dir, "key.log");
        atomicWrite(dst, "full log output\n");
        const entries = readdirSync(dir);
        assert.ok(entries.includes("key.log"));
        assert.equal(
            entries.some((e) => e.endsWith(".tmp")),
            false,
        );
    });

    test("同一キーへ連続 2 回書いても最終内容が一貫している（last writer wins）", () => {
        const dst = path.join(dir, "key.json");
        atomicWrite(dst, "first");
        atomicWrite(dst, "second");
        assert.equal(readFileSync(dst, "utf8"), "second");
        const entries = readdirSync(dir);
        assert.deepEqual(entries, ["key.json"]);
    });
});
