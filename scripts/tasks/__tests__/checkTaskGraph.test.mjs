import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHECK_SCRIPT = fileURLToPath(new URL("../checkTasks.mjs", import.meta.url));

describe("checkTasks の依存グラフ整合性検査", () => {
    let root;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "sincromisor-task-graph-"));
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    function writeTask(id, overrides = {}) {
        const category = overrides.category ?? "chore";
        const status = overrides.status ?? "open";
        const isTerminal = ["done", "cancelled", "superseded"].includes(status);
        const dependsOn = overrides.depends_on ?? [];
        const supersededBy = overrides.superseded_by ?? null;
        const verdict = overrides.verdict ?? (status === "done" ? "PASS" : null);
        const closedAt = overrides.closed_at ?? (isTerminal ? "2026-11-26" : null);
        const dir = join(root, category, id);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
            join(dir, "meta.yaml"),
            [
                `id: ${id}`,
                `title: グラフ検査テスト（${id}）`,
                `category: ${category}`,
                `status: ${status}`,
                dependsOn.length > 0
                    ? `depends_on:\n${dependsOn.map((d) => `  - ${d}`).join("\n")}`
                    : "depends_on: []",
                `superseded_by: ${supersededBy ?? "null"}`,
                "review: null",
                "reviewed_sha: null",
                `verdict: ${verdict ?? "null"}`,
                "attempts: 1",
                "legacy_ids: []",
                "created_at: 2026-11-26",
                `closed_at: ${closedAt ?? "null"}`,
                "",
            ].join("\n"),
        );
        writeFileSync(join(dir, "task.md"), `# グラフ検査テスト（${id}）\n`);
    }

    function runCheck() {
        const res = spawnSync(process.execPath, [CHECK_SCRIPT], {
            env: { ...process.env, TASKS_ROOT: root },
            encoding: "utf8",
        });
        assert.ifError(res.error);
        return res;
    }

    test("正常な有向非巡回グラフ（DAG）と終端タスクの過去依存は通過する", () => {
        writeTask("task-261126000001-base", { status: "done" });
        writeTask("task-261126000002-mid", {
            status: "open",
            depends_on: ["task-261126000001-base"],
        });
        writeTask("task-261126000003-leaf", {
            status: "open",
            depends_on: ["task-261126000001-base", "task-261126000002-mid"],
        });
        // 終端タスクが過去に cancelled タスクを参照していた履歴は許容する。
        writeTask("task-261126000004-old-cancelled", { status: "cancelled" });
        writeTask("task-261126000005-old-done", {
            status: "done",
            depends_on: ["task-261126000004-old-cancelled"],
        });

        const res = runCheck();
        assert.equal(res.status, 0, res.stderr);
    });

    test("depends_on の自己参照を検出し循環経路を出力して非ゼロ終了する", () => {
        writeTask("task-261126000001-self", {
            depends_on: ["task-261126000001-self"],
        });

        const res = runCheck();
        assert.equal(res.status, 1);
        assert.match(
            res.stderr,
            /depends_on cycle detected: task-261126000001-self -> task-261126000001-self/,
        );
    });

    test("depends_on の複数ノード循環参照を重複なく検出し非ゼロ終了する", () => {
        writeTask("task-261126000001-a", { depends_on: ["task-261126000002-b"] });
        writeTask("task-261126000002-b", { depends_on: ["task-261126000003-c"] });
        writeTask("task-261126000003-c", { depends_on: ["task-261126000001-a"] });

        const res = runCheck();
        assert.equal(res.status, 1);
        const matches = res.stderr.match(/depends_on cycle detected:/g) ?? [];
        assert.equal(matches.length, 1, res.stderr);
        assert.ok(
            res.stderr.includes(
                "task-261126000001-a -> task-261126000002-b -> task-261126000003-c -> task-261126000001-a",
            ),
            res.stderr,
        );
    });

    test("superseded_by の自己参照と循環参照を検出し非ゼロ終了する", () => {
        writeTask("task-261126000001-self-sup", {
            status: "superseded",
            superseded_by: "task-261126000001-self-sup",
        });
        writeTask("task-261126000002-sup-a", {
            status: "superseded",
            superseded_by: "task-261126000003-sup-b",
        });
        writeTask("task-261126000003-sup-b", {
            status: "superseded",
            superseded_by: "task-261126000002-sup-a",
        });

        const res = runCheck();
        assert.equal(res.status, 1);
        assert.ok(
            res.stderr.includes(
                "superseded_by cycle detected: task-261126000001-self-sup -> task-261126000001-self-sup",
            ),
            res.stderr,
        );
        assert.ok(
            res.stderr.includes(
                "superseded_by cycle detected: task-261126000002-sup-a -> task-261126000003-sup-b -> task-261126000002-sup-a",
            ),
            res.stderr,
        );
    });

    test("open / blocked タスクが cancelled または superseded タスクへ依存している場合に検出する", () => {
        writeTask("task-261126000001-cancelled", { status: "cancelled" });
        writeTask("task-261126000002-replacement", { status: "open" });
        writeTask("task-261126000003-superseded", {
            status: "superseded",
            superseded_by: "task-261126000002-replacement",
        });
        writeTask("task-261126000004-open-waiter", {
            status: "open",
            depends_on: ["task-261126000001-cancelled"],
        });
        writeTask("task-261126000005-blocked-waiter", {
            status: "blocked",
            depends_on: ["task-261126000003-superseded"],
        });

        const res = runCheck();
        assert.equal(res.status, 1);
        assert.ok(
            res.stderr.includes(
                "task-261126000004-open-waiter: depends_on references cancelled task task-261126000001-cancelled",
            ),
            res.stderr,
        );
        assert.ok(
            res.stderr.includes(
                "task-261126000005-blocked-waiter: depends_on references superseded task task-261126000003-superseded",
            ),
            res.stderr,
        );
    });
});
