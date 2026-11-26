import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../nextTasks.mjs", import.meta.url));

test("未レビューでも依存解決済みタスクを実行可能として返す", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-tasks-"));
    const id = "task-260808000000-ready";
    const dir = join(root, "tasks", "test", id);
    await mkdir(dir, { recursive: true });
    await writeFile(
        join(dir, "meta.yaml"),
        `id: ${id}\ntitle: ready\ncategory: test\nstatus: open\ndepends_on: []\nreview: null\nverdict: null\nattempts: 0\ncreated_at: 2026-08-08\n`,
    );

    try {
        const proc = spawnSync(process.execPath, [SCRIPT, "--json", "--ready-only"], {
            cwd: root,
            encoding: "utf8",
        });
        assert.ifError(proc.error);
        assert.equal(proc.status, 0, proc.stderr);
        const parsed = JSON.parse(proc.stdout);
        assert.equal(parsed.recommended?.id, id);
        assert.equal(parsed.recommended?.readyKind, "run");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
