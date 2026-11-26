import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    isLegacyMigratedTask,
    parseGitTaskHistory,
    parseMetricsArgs,
    summarizeLeadTimes,
} from "../metrics.mjs";

describe("parseGitTaskHistory", () => {
    test("1回の git log 出力からタスク単位の初回・最終時刻と重複なしコミット数を復元する", () => {
        const logOutput = [
            "COMMIT 1700003600",
            "tasks/task-management/task-261126000001-alpha/meta.yaml",
            "tasks/task-management/task-261126000001-alpha/task.md",
            "tasks/task-management/index.md",
            "",
            "COMMIT 1700001800",
            "tasks/backend/task-261126000002-beta/task.md",
            "",
            "COMMIT 1700000000",
            "tasks/task-management/task-261126000001-alpha/meta.yaml",
            "README.md",
            "",
        ].join("\n");

        const history = parseGitTaskHistory(logOutput, "tasks");
        assert.deepEqual(history.get("tasks/task-management/task-261126000001-alpha"), {
            first: 1700000000,
            last: 1700003600,
            count: 2,
        });
        assert.deepEqual(history.get("tasks/backend/task-261126000002-beta"), {
            first: 1700001800,
            last: 1700001800,
            count: 1,
        });
        assert.equal(history.has("tasks/task-management/index.md"), false);
    });
});

describe("isLegacyMigratedTask と summarizeLeadTimes", () => {
    test("旧レイアウト移行タスクと現行運用タスクを区別して統計を算出する", () => {
        const nativeMeta = {
            id: "task-261126000001-native",
            title: "現行タスク",
            category: "task-management",
            status: "done",
            depends_on: [],
            superseded_by: null,
            review: null,
            reviewed_sha: null,
            verdict: "PASS",
            attempts: 1,
            created_at: "2026-11-26",
            closed_at: "2026-11-26",
            extra: { legacy_ids: [] },
        };
        const legacyWithId = {
            ...nativeMeta,
            id: "task-1006-old",
            extra: { legacy_ids: ["TASK-1006"] },
        };
        const legacyWithoutClosedAt = {
            ...nativeMeta,
            id: "task-260501000000-migrated",
            attempts: 0,
            closed_at: null,
        };

        assert.equal(isLegacyMigratedTask(nativeMeta), false);
        assert.equal(isLegacyMigratedTask(legacyWithId), true);
        assert.equal(isLegacyMigratedTask(legacyWithoutClosedAt), true);

        const summary = summarizeLeadTimes([
            { status: "done", leadTimeSec: 600, isLegacy: false },
            { status: "done", leadTimeSec: 1800, isLegacy: false },
            { status: "open", leadTimeSec: 300, isLegacy: false },
            { status: "done", leadTimeSec: 864000, isLegacy: true },
        ]);
        assert.deepEqual(summary.currentDone, { count: 2, avgSec: 1200, medianSec: 1200 });
        assert.deepEqual(summary.legacyDone, { count: 1, avgSec: 864000, medianSec: 864000 });
    });
});

describe("parseMetricsArgs", () => {
    test("--category・--all・--json・対象パスを解釈する", () => {
        const parsed = parseMetricsArgs(["--category=task-management,docs", "--all", "--json"]);
        assert.equal(parsed.all, true);
        assert.equal(parsed.json, true);
        assert.deepEqual([...parsed.categories], ["task-management", "docs"]);

        const single = parseMetricsArgs(["tasks/task-management/task-261126000001-a"]);
        assert.equal(single.target, "tasks/task-management/task-261126000001-a");
        assert.equal(single.all, false);
    });
});
