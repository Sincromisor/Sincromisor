import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    buildCloseCommitPaths,
    getPrivateTaskArtifactReason,
    MAX_PUBLIC_TASK_ARTIFACT_BYTES,
} from "../lib.mjs";

describe("buildCloseCommitPaths（close のコミット対象パス集合）", () => {
    test("自タスクディレクトリのみを返す", () => {
        const paths = buildCloseCommitPaths("tasks/chore/task-260101000000-fixture");
        assert.deepEqual(paths, ["tasks/chore/task-260101000000-fixture"]);
    });

    test("カテゴリ index.md を含まない（グローバル index は tasks:reindex が扱う）", () => {
        const paths = buildCloseCommitPaths("tasks/chore/task-260101000000-fixture");
        assert.equal(
            paths.some((p) => p.endsWith("index.md")),
            false,
        );
        assert.ok(!paths.includes("tasks/chore/index.md"));
    });

    test("タスク dir の外を触らない（互いに素: 別タスクの dir を含まない）", () => {
        const a = buildCloseCommitPaths("tasks/chore/task-A");
        const b = buildCloseCommitPaths("tasks/chore/task-B");
        const overlap = a.filter((p) => b.includes(p));
        assert.deepEqual(overlap, []);
        assert.equal(
            a.every((p) => p.startsWith("tasks/chore/task-A")),
            true,
        );
        assert.equal(
            b.every((p) => p.startsWith("tasks/chore/task-B")),
            true,
        );
    });

    test("末尾スラッシュは正規化される（git diff --cached の判定と一致）", () => {
        assert.deepEqual(buildCloseCommitPaths("tasks/chore/fixture/"), ["tasks/chore/fixture"]);
        assert.deepEqual(buildCloseCommitPaths("tasks/chore/fixture///"), ["tasks/chore/fixture"]);
    });
});

describe("getPrivateTaskArtifactReason（非公開artifact境界）", () => {
    test("task artifact内の動画、screenshot、raw replayを拒否する", () => {
        assert.ok(
            getPrivateTaskArtifactReason("tasks/a/task-1/artifacts/video/input.mp4", 10)?.includes(
                ".mp4",
            ),
        );
        assert.ok(
            getPrivateTaskArtifactReason(
                "tasks/a/task-1/artifacts/replay/capture.ndjson.gz",
                10,
            )?.includes(".ndjson"),
        );
        assert.ok(
            getPrivateTaskArtifactReason(
                "tasks/a/task-1/artifacts/evidence/screenshot.png",
                10,
            )?.includes(".png"),
        );
    });

    test("private directoryと巨大artifactを拒否する", () => {
        assert.equal(
            getPrivateTaskArtifactReason("tasks/a/task-1/artifacts/private/source.bin", 10),
            "private artifact directory",
        );
        assert.ok(
            getPrivateTaskArtifactReason(
                "tasks/a/task-1/artifacts/result.json",
                MAX_PUBLIC_TASK_ARTIFACT_BYTES + 1,
            )?.includes("exceeds"),
        );
    });

    test("小さな集計結果とtask外fixtureは許可する", () => {
        assert.equal(getPrivateTaskArtifactReason("tasks/a/task-1/artifacts/summary.json", 100), null);
        assert.equal(getPrivateTaskArtifactReason("src/fixtures/replay.ndjson", 100), null);
    });
});
