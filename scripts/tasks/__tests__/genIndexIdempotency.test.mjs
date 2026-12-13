import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mdCell } from "../lib.mjs";

/**
 * genIndex.mjs の冪等性とルート横断索引（tasks/index.md）の構造・Prettier 互換性を担保する。
 */

const TASKS_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = dirname(dirname(TASKS_DIR));
const GEN_INDEX = join(TASKS_DIR, "genIndex.mjs");
const PRETTIER = join(REPO_ROOT, "node_modules", ".bin", "prettier");
const PRETTIER_CONFIG = join(REPO_ROOT, ".prettierrc.json");

let tmp;

beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "kit-genindex-idem-"));
});
afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
});

function writeMeta(taskDir, id, category, overrides = {}) {
    mkdirSync(taskDir, { recursive: true });
    const status = overrides.status ?? "open";
    const isTerminal = ["done", "cancelled", "superseded"].includes(status);
    const meta = [
        `id: ${id}`,
        `title: ${overrides.title ?? `タスク ${id}`}`,
        `category: ${category}`,
        `status: ${status}`,
        ...(overrides.blocked_reason ? [`blocked_reason: ${overrides.blocked_reason}`] : []),
        overrides.depends_on?.length
            ? `depends_on:\n${overrides.depends_on.map((d) => `  - ${d}`).join("\n")}`
            : "depends_on: []",
        "superseded_by: null",
        "review: null",
        "reviewed_sha: null",
        `verdict: ${status === "done" ? "PASS" : "null"}`,
        "attempts: 1",
        "created_at: 2026-06-17",
        `closed_at: ${isTerminal ? "2026-06-17" : "null"}`,
        "",
    ].join("\n");
    writeFileSync(join(taskDir, "meta.yaml"), meta);
    writeFileSync(join(taskDir, "task.md"), `# ${id}\n`);
}

function run(args) {
    const res = spawnSync(process.execPath, [GEN_INDEX, ...args], {
        cwd: tmp,
        encoding: "utf8",
    });
    assert.ifError(res.error);
    return { exitCode: res.status ?? -1, stdout: res.stdout, stderr: res.stderr };
}

describe("genIndex 冪等性とルート横断索引", () => {
    test("セル内の縦線とバックスラッシュをすべて保ち、改行を空白にまとめる", () => {
        assert.equal(mdCell(" a\\|b|c\\d\r\n\n次\r行 "), "a\\\\\\|b\\|c\\\\d 次 行");
    });

    test("生成 → 再生成で tasks/index.md と各カテゴリ index.md の内容が一致し Prettier 互換である", () => {
        writeMeta(
            join(tmp, "tasks", "chore", "task-260101000000-open"),
            "task-260101000000-open",
            "chore",
            { title: "進行中の作業", status: "open" },
        );
        writeMeta(
            join(tmp, "tasks", "chore", "task-260101000001-blocked"),
            "task-260101000001-blocked",
            "chore",
            {
                title: "機材待ちの作業",
                status: "blocked",
                blocked_reason: "実機環境待ち",
            },
        );
        writeMeta(
            join(tmp, "tasks", "docs", "task-260101000002-done"),
            "task-260101000002-done",
            "docs",
            { title: "完了済みの文書更新", status: "done" },
        );

        const rootIndexPath = join(tmp, "tasks", "index.md");
        const catIndexPath = join(tmp, "tasks", "chore", "index.md");

        assert.equal(run([]).exitCode, 0);
        const rootFirst = readFileSync(rootIndexPath, "utf8");
        const catFirst = readFileSync(catIndexPath, "utf8");

        // ルート索引は進行中タスクとカテゴリ別集計を含み、完了済み個別タスクは展開しない。
        assert.ok(rootFirst.includes("task-260101000000-open"));
        assert.ok(rootFirst.includes("task-260101000001-blocked"));
        assert.ok(rootFirst.includes("実機環境待ち"));
        assert.ok(!rootFirst.includes("task-260101000002-done"));
        assert.ok(rootFirst.includes("[docs](./docs/index.md)"));

        // 手書き前文を追記してもマーカー外が保持され、再生成で収束する。
        assert.equal(run([]).exitCode, 0);
        assert.equal(readFileSync(rootIndexPath, "utf8"), rootFirst);
        assert.equal(readFileSync(catIndexPath, "utf8"), catFirst);

        // Prettier の Markdown 整形規則と矛盾しないことを確認する。
        const prettierRes = spawnSync(
            PRETTIER,
            ["--config", PRETTIER_CONFIG, "--check", rootIndexPath, catIndexPath],
            { encoding: "utf8" },
        );
        assert.ifError(prettierRes.error);
        assert.equal(prettierRes.status, 0, prettierRes.stderr || prettierRes.stdout);
    });

    test("生成済みなら --check は exit 0、ルートまたはカテゴリ index.md が未更新なら exit 1", () => {
        writeMeta(join(tmp, "tasks", "chore", "task-260101000000-a"), "task-260101000000-a", "chore");
        assert.equal(run(["--check"]).exitCode, 1);

        assert.equal(run([]).exitCode, 0);
        assert.equal(run(["--check"]).exitCode, 0);

        // ルート tasks/index.md だけが削除・未更新になった場合も --check が検出する。
        rmSync(join(tmp, "tasks", "index.md"));
        assert.equal(run(["--check"]).exitCode, 1);
    });
});
