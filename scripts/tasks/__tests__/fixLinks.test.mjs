import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractHeadingAnchors, slugifyHeading } from "../fixLinks.mjs";

const FIX_LINKS_SCRIPT = fileURLToPath(new URL("../fixLinks.mjs", import.meta.url));

describe("extractHeadingAnchors / slugifyHeading", () => {
    test("識別子の下線は保持し、強調の下線は除く", () => {
        assert.equal(
            slugifyHeading("認証済み `user_id` / `role` の伝播と契約変更点"),
            "認証済み-user_id--role-の伝播と契約変更点",
        );
        assert.equal(slugifyHeading("user_id _確認_ __必須__ `__name__`"), "user_id-確認-必須-__name__");
    });

    test("日本語の句読点・中黒・空白・コード装飾を GitHub 互換スラッグへ変換し重複連番を付与する", () => {
        assert.equal(slugifyHeading("調査・比較・評価タスクの完了判断"), "調査比較評価タスクの完了判断");
        assert.equal(slugifyHeading("旧形式の ID"), "旧形式の-id");
        assert.equal(
            slugifyHeading("2. 静的検査 / フォーマッタ / コミット前確認"),
            "2-静的検査--フォーマッタ--コミット前確認",
        );

        const md = [
            "# 見出し一覧",
            "",
            "## 調査・比較・評価タスクの完了判断",
            "",
            "```md",
            "## コードブロック内の疑似見出し",
            "```",
            "",
            "## 重複セクション",
            "## 重複セクション",
            "",
        ].join("\n");

        const anchors = extractHeadingAnchors(md);
        assert.equal(anchors.has("調査比較評価タスクの完了判断"), true);
        assert.equal(anchors.has("コードブロック内の疑似見出し"), false);
        assert.equal(anchors.has("重複セクション"), true);
        assert.equal(anchors.has("重複セクション-1"), true);
    });
});

describe("fixLinks CLI（パス修復・アンカー検証・--check 終了コード）", () => {
    let tmp;

    beforeEach(() => {
        tmp = mkdtempSync(join(tmpdir(), "sincromisor-fixlinks-"));
        mkdirSync(join(tmp, "tasks", "cat", "task-261127000001-sample"), { recursive: true });
        writeFileSync(
            join(tmp, "tasks", "README.md"),
            "# タスク管理\n\n## 公開成果物と非公開検証原本\n\n本文。\n",
        );
    });

    afterEach(() => {
        rmSync(tmp, { recursive: true, force: true });
    });

    function runFixLinks(args = []) {
        const res = spawnSync(process.execPath, [FIX_LINKS_SCRIPT, ...args], {
            cwd: tmp,
            encoding: "utf8",
        });
        assert.ifError(res.error);
        return res;
    }

    test("深さのずれた相対リンクを --check で検出し、--apply で修復後 --check が通過する", () => {
        const taskMd = join(tmp, "tasks", "cat", "task-261127000001-sample", "task.md");
        writeFileSync(
            taskMd,
            [
                "# サンプル",
                "",
                // 本来は ../../README.md だが ../ が1段足りないリンク
                "参照: [公開範囲](../README.md#公開成果物と非公開検証原本)",
                "",
                "```md",
                "コード例: [存在しない](../../../nowhere.md#missing)",
                "```",
                "",
            ].join("\n"),
        );

        const checkBefore = runFixLinks(["--check"]);
        assert.equal(checkBefore.status, 1);
        assert.ok(checkBefore.stdout.includes("../../README.md#公開成果物と非公開検証原本"));

        const applied = runFixLinks(["--apply"]);
        assert.equal(applied.status, 0, applied.stderr);
        assert.ok(readFileSync(taskMd, "utf8").includes("(../../README.md#公開成果物と非公開検証原本)"));

        const checkAfter = runFixLinks(["--check"]);
        assert.equal(checkAfter.status, 0, checkAfter.stderr);
    });

    test("ファイルが存在しても見出しアンカーが存在しない場合は --check が非ゼロ終了する", () => {
        const taskMd = join(tmp, "tasks", "cat", "task-261127000001-sample", "task.md");
        writeFileSync(
            taskMd,
            [
                "# サンプル",
                "",
                "他ファイル欠落アンカー: [壊れたアンカー](../../README.md#存在しない見出し)",
                "同一ファイル欠落アンカー: [自己参照](#未定義の節)",
                "",
            ].join("\n"),
        );

        const res = runFixLinks(["--check"]);
        assert.equal(res.status, 1);
        assert.ok(res.stdout.includes("存在しない見出し"), res.stdout);
        assert.ok(res.stdout.includes("未定義の節"), res.stdout);
    });
});
