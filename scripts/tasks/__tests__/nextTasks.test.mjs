import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const NEXT_SCRIPT = fileURLToPath(new URL("../nextTasks.mjs", import.meta.url));
const SET_SCRIPT = fileURLToPath(new URL("../setMeta.mjs", import.meta.url));
const CHECK_SCRIPT = fileURLToPath(new URL("../checkTasks.mjs", import.meta.url));

describe("nextTasks と blocked_reason の管理", () => {
    let root;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "next-tasks-"));
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    async function writeTask(category, id, fields = {}) {
        const status = fields.status ?? "open";
        const isTerminal = ["done", "cancelled", "superseded"].includes(status);
        const dir = join(root, "tasks", category, id);
        await mkdir(dir, { recursive: true });
        const lines = [
            `id: ${id}`,
            `title: テストタスク（${id}）`,
            `category: ${category}`,
            `status: ${status}`,
            ...(fields.blocked_reason ? [`blocked_reason: ${fields.blocked_reason}`] : []),
            fields.depends_on?.length
                ? `depends_on:\n${fields.depends_on.map((d) => `  - ${d}`).join("\n")}`
                : "depends_on: []",
            "superseded_by: null",
            "review: null",
            "reviewed_sha: null",
            `verdict: ${fields.verdict ?? (status === "done" ? "PASS" : "null")}`,
            "attempts: 0",
            "legacy_ids: []",
            `created_at: ${fields.created_at ?? "2026-11-26"}`,
            `closed_at: ${isTerminal ? "2026-11-26" : "null"}`,
            "",
        ];
        await writeFile(join(dir, "meta.yaml"), lines.join("\n"), "utf8");
        await writeFile(join(dir, "task.md"), `# テストタスク（${id}）\n`, "utf8");
        return dir;
    }

    function runNext(args = []) {
        const proc = spawnSync(process.execPath, [NEXT_SCRIPT, ...args], {
            cwd: root,
            encoding: "utf8",
        });
        assert.ifError(proc.error);
        return proc;
    }

    test("未レビューでも依存解決済みタスクを実行可能として返す", async () => {
        const id = "task-260808000000-ready";
        await writeTask("test", id);

        const proc = runNext(["--json", "--ready-only"]);
        assert.equal(proc.status, 0, proc.stderr);
        const parsed = JSON.parse(proc.stdout);
        assert.equal(parsed.recommended?.id, id);
        assert.equal(parsed.recommended?.readyKind, "run");
    });

    test("--category で対象カテゴリに絞り込みつつ他カテゴリの完了済み依存を解決できる", async () => {
        await writeTask("infra", "task-260801000000-infra-open", { created_at: "2026-08-01" });
        await writeTask("backend", "task-260802000000-dep-done", { status: "done" });
        await writeTask("asr", "task-260809000000-asr-ready", {
            depends_on: ["task-260802000000-dep-done"],
            created_at: "2026-08-09",
        });
        await writeTask("docs", "task-260810000000-docs-ready", { created_at: "2026-08-10" });

        // 絞り込みなしでは作成日の古い infra が最優先になる。
        const all = JSON.parse(runNext(["--json"]).stdout);
        assert.equal(all.recommended?.id, "task-260801000000-infra-open");

        // 単一カテゴリ絞り込みでは asr のみが対象になり、backend の done 依存も解決済みと判定される。
        const asrOnly = JSON.parse(runNext(["--json", "--category=asr"]).stdout);
        assert.equal(asrOnly.recommended?.id, "task-260809000000-asr-ready");
        assert.equal(asrOnly.ready.length, 1);

        // カンマ区切りの複数カテゴリ指定にも対応する。
        const multi = JSON.parse(runNext(["--json", "--category", "asr,docs"]).stdout);
        assert.deepEqual(
            multi.ready.map((t) => t.id),
            ["task-260809000000-asr-ready", "task-260810000000-docs-ready"],
        );
    });

    test("blocked_reason を setMeta で設定・自動消去でき、BLOCKED 表示と JSON 出力に含める", async () => {
        const dir = await writeTask("motion", "task-260712000000-hw-wait");

        // open のまま blocked_reason だけを設定しようとすると拒否する。
        const invalidSet = spawnSync(
            process.execPath,
            [SET_SCRIPT, dir, "blocked_reason=実機待ち"],
            { cwd: root, encoding: "utf8" },
        );
        assert.equal(invalidSet.status, 1);

        // status=blocked と同時に blocked_reason を設定できる。
        const blockedSet = spawnSync(
            process.execPath,
            [SET_SCRIPT, dir, "status=blocked", "blocked_reason=M1 MacBook Air実機待ち"],
            { cwd: root, encoding: "utf8" },
        );
        assert.equal(blockedSet.status, 0, blockedSet.stderr);

        const checkOk = spawnSync(process.execPath, [CHECK_SCRIPT], {
            cwd: root,
            env: { ...process.env, TASKS_ROOT: join(root, "tasks") },
            encoding: "utf8",
        });
        assert.equal(checkOk.status, 0, checkOk.stderr);

        const textOut = runNext().stdout;
        assert.ok(textOut.includes("停止理由: M1 MacBook Air実機待ち"), textOut);

        const jsonOut = JSON.parse(runNext(["--json"]).stdout);
        assert.equal(jsonOut.blocked[0]?.blocked_reason, "M1 MacBook Air実機待ち");

        // status=open へ戻すと blocked_reason が自動消去される。
        const reopen = spawnSync(process.execPath, [SET_SCRIPT, dir, "status=open"], {
            cwd: root,
            encoding: "utf8",
        });
        assert.equal(reopen.status, 0, reopen.stderr);
        const metaText = await readFile(join(dir, "meta.yaml"), "utf8");
        assert.ok(!metaText.includes("blocked_reason"), metaText);
    });
});
