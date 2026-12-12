import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findPrivateArtifacts, MAX_PUBLIC_TASK_ARTIFACT_BYTES } from "../lib.mjs";

const CHECK_SCRIPT = fileURLToPath(new URL("../checkTasks.mjs", import.meta.url));

describe("checkTasks の非公開・大容量成果物検査", () => {
    let root;
    let taskDir;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "sincromisor-check-private-"));
        taskDir = join(root, "chore", "task-261126000000-sample");
        mkdirSync(join(taskDir, "artifacts"), { recursive: true });
        writeFileSync(
            join(taskDir, "meta.yaml"),
            [
                "id: task-261126000000-sample",
                "title: 公開成果物の検査確認",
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
        writeFileSync(join(taskDir, "task.md"), "# 公開成果物の検査確認\n");
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    function runCheck() {
        const res = spawnSync(process.execPath, [CHECK_SCRIPT], {
            env: { ...process.env, TASKS_ROOT: root },
            encoding: "utf8",
        });
        assert.ifError(res.error);
        return res;
    }

    test("公開可能な小規模集計ファイル（JSON / CSV）は通過する", async () => {
        writeFileSync(join(taskDir, "artifacts", "summary.json"), '{"count":1}\n');
        writeFileSync(join(taskDir, "artifacts", "metrics.csv"), "name,value\na,1\n");

        assert.deepEqual(await findPrivateArtifacts(taskDir), []);
        const res = runCheck();
        assert.equal(res.status, 0, res.stderr);
    });

    test("タスク直下と確認用ディレクトリでも違反のパスと理由を示す", () => {
        const checks = join(taskDir, "acceptance");
        mkdirSync(checks);
        const image = join(taskDir, "sample.png");
        const raw = join(checks, "sample.jsonl");
        const compressed = join(checks, "frames.NDJSON.zst");
        const summary = join(checks, "summary.csv");
        writeFileSync(summary, "");
        truncateSync(summary, MAX_PUBLIC_TASK_ARTIFACT_BYTES);
        writeFileSync(join(root, "fixture.png"), "outside");
        assert.equal(runCheck().status, 0);

        for (const path of [image, raw, compressed]) writeFileSync(path, "sample");
        truncateSync(summary, MAX_PUBLIC_TASK_ARTIFACT_BYTES + 1);
        const res = runCheck();
        assert.equal(res.status, 1);
        for (const [path, extension] of [[image, ".png"], [raw, ".jsonl"], [compressed, ".ndjson"]]) {
            assert.ok(res.stderr.includes(`${path} (private/raw artifact extension: ${extension})`));
        }
        assert.ok(res.stderr.includes(`${summary} (public artifact exceeds ${MAX_PUBLIC_TASK_ARTIFACT_BYTES} bytes)`));
    });

    test("動画・画像・未加工再生記録（圧縮含む）を検出し非ゼロ終了する", () => {
        const mp4Path = join(taskDir, "artifacts", "capture.mp4");
        const pngPath = join(taskDir, "artifacts", "screen.png");
        const replayPath = join(taskDir, "artifacts", "frames.ndjson.gz");
        writeFileSync(mp4Path, "video");
        writeFileSync(pngPath, "image");
        writeFileSync(replayPath, "replay");

        const res = runCheck();
        assert.equal(res.status, 1);
        assert.ok(res.stderr.includes(mp4Path));
        assert.ok(res.stderr.includes(".mp4"));
        assert.ok(res.stderr.includes(pngPath));
        assert.ok(res.stderr.includes(".png"));
        assert.ok(res.stderr.includes(replayPath));
        assert.ok(res.stderr.includes(".ndjson"));
    });

    test("artifacts/private/ 配下のファイルを検出し非ゼロ終了する", () => {
        const privateDir = join(taskDir, "artifacts", "private");
        mkdirSync(privateDir, { recursive: true });
        const secretPath = join(privateDir, "notes.txt");
        writeFileSync(secretPath, "private");

        const res = runCheck();
        assert.equal(res.status, 1);
        assert.ok(res.stderr.includes(secretPath));
        assert.ok(res.stderr.includes("private artifact directory"));
    });

    test("5 MiB を超える成果物を検出し非ゼロ終了する", () => {
        const largePath = join(taskDir, "artifacts", "dump.json");
        writeFileSync(largePath, "");
        truncateSync(largePath, MAX_PUBLIC_TASK_ARTIFACT_BYTES + 1);

        const res = runCheck();
        assert.equal(res.status, 1);
        assert.ok(res.stderr.includes(largePath));
        assert.ok(res.stderr.includes(`exceeds ${MAX_PUBLIC_TASK_ARTIFACT_BYTES} bytes`));
    });
});
