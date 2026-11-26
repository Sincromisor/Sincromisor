import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseDoneArgs } from "../doneTask.mjs";

const DONE_SCRIPT = fileURLToPath(new URL("../doneTask.mjs", import.meta.url));

describe("doneTask（通常変更の完了準備一括実行）", () => {
    let tmp;

    beforeEach(() => {
        tmp = mkdtempSync(join(tmpdir(), "sincromisor-done-task-"));
    });

    afterEach(() => {
        rmSync(tmp, { recursive: true, force: true });
    });

    function createTask(id = "task-261126000001-sample") {
        const taskDir = join(tmp, "tasks", "chore", id);
        mkdirSync(taskDir, { recursive: true });
        writeFileSync(
            join(taskDir, "meta.yaml"),
            [
                `id: ${id}`,
                "title: 通常変更の完了準備確認",
                "category: chore",
                "status: open",
                "depends_on: []",
                "superseded_by: null",
                "review: null",
                "reviewed_sha: null",
                "verdict: null",
                "attempts: 0",
                "legacy_ids: []",
                "created_at: 2026-11-26",
                "closed_at: null",
                "",
            ].join("\n"),
        );
        // Prettier で整形される箇条書きを含む task.md を用意する。
        writeFileSync(join(taskDir, "task.md"), "# 通常変更の完了準備確認\n\n*   完了済み項目\n");
        return taskDir;
    }

    function runDone(args) {
        const res = spawnSync(process.execPath, [DONE_SCRIPT, ...args], {
            cwd: tmp,
            env: { ...process.env, TASKS_ROOT: join(tmp, "tasks") },
            encoding: "utf8",
        });
        assert.ifError(res.error);
        return res;
    }

    test("parseDoneArgs が既定 attempts=1 と明示指定・不正値を正しく扱う", () => {
        assert.deepEqual(parseDoneArgs(["tasks/chore/task-1/"]), {
            taskDir: "tasks/chore/task-1",
            attempts: 1,
        });
        assert.deepEqual(parseDoneArgs(["tasks/chore/task-1", "attempts=3"]), {
            taskDir: "tasks/chore/task-1",
            attempts: 3,
        });
        assert.throws(() => parseDoneArgs([]));
        assert.throws(() => parseDoneArgs(["tasks/chore/task-1", "attempts=0"]));
        assert.throws(() => parseDoneArgs(["tasks/chore/task-1", "verdict=FAIL"]));
    });

    test("最小構成タスクで状態更新・Prettier整形・ルート/カテゴリ索引生成・整合検査を一括完了する", () => {
        const taskDir = createTask();
        const res = runDone([taskDir, "attempts=2"]);
        assert.equal(res.status, 0, res.stderr);

        const metaText = readFileSync(join(taskDir, "meta.yaml"), "utf8");
        assert.match(metaText, /status: done/);
        assert.match(metaText, /verdict: PASS/);
        assert.match(metaText, /attempts: 2/);
        assert.match(metaText, /closed_at: \d{4}-\d{2}-\d{2}/);

        // Prettier 整形により `*   完了済み項目` が `- 完了済み項目` に整えられる。
        const taskMd = readFileSync(join(taskDir, "task.md"), "utf8");
        assert.ok(taskMd.includes("- 完了済み項目"), taskMd);

        // ルート・カテゴリの両索引が生成されている。
        assert.equal(existsSync(join(tmp, "tasks", "index.md")), true);
        assert.equal(existsSync(join(tmp, "tasks", "chore", "index.md")), true);
    });

    test("task.md 欠落や非公開成果物がある場合は done 化せず非ゼロ終了する", () => {
        const taskWithPrivate = createTask("task-261126000002-private");
        mkdirSync(join(taskWithPrivate, "artifacts"), { recursive: true });
        writeFileSync(join(taskWithPrivate, "artifacts", "capture.mp4"), "video");

        const resPrivate = runDone([taskWithPrivate]);
        assert.equal(resPrivate.status, 1);
        assert.ok(resPrivate.stderr.includes("capture.mp4"), resPrivate.stderr);
        assert.match(readFileSync(join(taskWithPrivate, "meta.yaml"), "utf8"), /status: open/);

        const taskMissingMd = createTask("task-261126000003-missing-md");
        rmSync(join(taskMissingMd, "task.md"));
        const resMissing = runDone([taskMissingMd]);
        assert.equal(resMissing.status, 1);
        assert.match(readFileSync(join(taskMissingMd, "meta.yaml"), "utf8"), /status: open/);
    });
});
