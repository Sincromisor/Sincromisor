import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
    collectKnownTaskIds,
    findEscapedNewline,
    validateCommitMessage,
} from "../checkCommitMessage.mjs";

const CHECK_SCRIPT = fileURLToPath(new URL("../checkCommitMessage.mjs", import.meta.url));

const VALID = [
    "fix(rtc): 接続失敗時の再試行を修正",
    "",
    "一時的な切断から復旧できるよう再試行条件を修正した。対象テストで確認し、既知の残リスクはない。",
    "",
    "Refs: task-260101000000-example",
].join("\n");

describe("validateCommitMessage", () => {
    test("日本語散文の標準形式を許可する", () => {
        assert.deepEqual(validateCommitMessage(VALID), []);
    });

    test("英語だけの件名と本文を拒否する", () => {
        const errors = validateCommitMessage("fix(rtc): retry connection\n\nFix retry handling.");
        assert.ok(errors.includes("件名の要約を日本語で書いてください。"));
        assert.ok(errors.includes("本文を日本語の散文で書いてください。"));
    });

    test("英語の項目ラベルを拒否する", () => {
        assert.ok(
            validateCommitMessage("fix(rtc): 再試行を修正\n\nWhy: 必要なため。").includes(
                "Why/What/Verify/Riskなどの英語の項目ラベルを使わないでください。",
            ),
        );
    });

    test("本文の項目分けと手動折り返しを拒否する", () => {
        assert.ok(
            validateCommitMessage("fix(rtc): 再試行を修正\n\n理由を書く。\n変更を書く。").includes(
                "本文は項目分けや手動折り返しをせず、一段落一行で書いてください。",
            ),
        );
    });

    test("本文のないコミットを拒否する", () => {
        assert.ok(
            validateCommitMessage("fix(rtc): 再試行を修正\n\nRefs: task-1").includes(
                "変更理由、主な変更、確認、残リスクを含む日本語の本文を書いてください。",
            ),
        );
        assert.ok(
            validateCommitMessage("fix(rtc): 再試行を修正").includes(
                "変更理由、主な変更、確認、残リスクを含む日本語の本文を書いてください。",
            ),
        );
    });

    test("フッターへ任意の英語項目を追加できない", () => {
        assert.ok(
            validateCommitMessage(`${VALID}\nStatus: done`).includes(
                "フッターはRefsまたはGitが定義する固定項目だけにしてください。",
            ),
        );
    });

    test("knownTaskIds 指定時は実在タスクと旧形式 TASK-... の複数指定を許可し、未存在の task-... を拒否する", () => {
        const knownTaskIds = new Set(["task-260101000000-example", "task-260101000001-other"]);
        assert.deepEqual(validateCommitMessage(VALID, { knownTaskIds }), []);

        const multiRefs = [
            "fix(rtc): 複数タスクの参照を確認",
            "",
            "関連タスクをまとめて解消したため複数IDを記録した。単体テストで確認し、既知の残リスクはない。",
            "",
            "Refs: task-260101000000-example, TASK-1006",
            "Refs: task-260101000001-other",
        ].join("\n");
        assert.deepEqual(validateCommitMessage(multiRefs, { knownTaskIds }), []);

        const missingErrors = validateCommitMessage(
            VALID.replace("task-260101000000-example", "task-260101999999-missing"),
            { knownTaskIds },
        );
        assert.ok(
            missingErrors.includes(
                "Refsに存在しないタスクIDが含まれています: task-260101999999-missing",
            ),
        );
    });

    test("--file CLI 実行時に TASKS_ROOT 配下の実在タスクを照合する", () => {
        const tmp = mkdtempSync(join(tmpdir(), "check-commit-msg-"));
        try {
            const taskDir = join(tmp, "tasks", "chore", "task-260101000000-example");
            mkdirSync(taskDir, { recursive: true });
            writeFileSync(join(taskDir, "meta.yaml"), "id: task-260101000000-example\n");
            assert.deepEqual(
                [...collectKnownTaskIds(join(tmp, "tasks"))],
                ["task-260101000000-example"],
            );

            const msgFile = join(tmp, "COMMIT_EDITMSG");
            writeFileSync(msgFile, VALID);
            const ok = spawnSync(process.execPath, [CHECK_SCRIPT, "--file", msgFile], {
                env: { ...process.env, TASKS_ROOT: join(tmp, "tasks") },
                encoding: "utf8",
            });
            assert.equal(ok.status, 0, ok.stderr);

            writeFileSync(
                msgFile,
                VALID.replace("task-260101000000-example", "task-260101000000-typo"),
            );
            const ng = spawnSync(process.execPath, [CHECK_SCRIPT, "--file", msgFile], {
                env: { ...process.env, TASKS_ROOT: join(tmp, "tasks") },
                encoding: "utf8",
            });
            assert.equal(ng.status, 1);
            assert.ok(ng.stderr.includes("task-260101000000-typo"));
        } finally {
            rmSync(tmp, { recursive: true, force: true });
        }
    });
});

describe("findEscapedNewline", () => {
    test("構造用に埋め込まれたエスケープ改行を検出する", () => {
        assert.equal(findEscapedNewline("fix(rtc): 再試行を修正\\n\\nRefs: task-1"), "\\n\\n");
    });

    test("本文中の正当な文字列表現は誤検出しない", () => {
        assert.equal(findEscapedNewline("パーサーは例中の文字列\\nを受理する。"), null);
    });
});
