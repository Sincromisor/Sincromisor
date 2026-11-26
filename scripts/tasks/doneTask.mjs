#!/usr/bin/env node
/**
 * 通常変更のコミット前に必要なタスク完了準備を 1 コマンドで実行する（コミット自体は行わない）。
 *
 *   node scripts/tasks/doneTask.mjs <task-dir> [attempts=1]
 *
 * 実行内容:
 *   1. `<task-dir>` の必須ファイル（`meta.yaml` / `task.md`）と公開成果物境界を事前検査する。
 *   2. `setMeta.mjs` で `status=done verdict=PASS attempts=<n>`（省略時 `1`）へ更新する。
 *   3. `<task-dir>` 配下の Markdown ファイルを Prettier で整形する。
 *   4. `genIndex.mjs`（`tasks:index`）でルート・カテゴリ索引を再生成する。
 *   5. `checkTasks.mjs`（`tasks:check`）と `genIndex.mjs --check`（`tasks:index:check`）で整合性を検証する。
 *
 * 通常変更では実装コード・設計文書・タスク状態・索引を 1 コミットにまとめるため、
 * 本スクリプトは `git add` や `git commit` を行わず、ファイル更新と検査完了までを責務とする。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findPrivateArtifacts, readMeta } from "./lib.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(dirname(SCRIPTS_DIR));

function fail(msg) {
    console.error(`エラー: ${msg}`);
    process.exit(1);
}

/** @param {string[]} argv */
function run(argv) {
    execFileSync(argv[0], argv.slice(1), { stdio: "inherit" });
}

/**
 * CLI 引数を解析する純粋関数。
 * @param {string[]} argv
 * @returns {{ taskDir: string, attempts: number }}
 */
export function parseDoneArgs(argv) {
    const [taskDirRaw, ...pairs] = argv;
    if (!taskDirRaw || taskDirRaw.startsWith("-")) {
        throw new Error("使い方: doneTask.mjs <task-dir> [attempts=<n>]");
    }
    const taskDir = taskDirRaw.replace(/\/+$/, "");
    let attempts = 1;
    for (const pair of pairs) {
        const eq = pair.indexOf("=");
        const key = eq === -1 ? pair : pair.slice(0, eq);
        const value = eq === -1 ? "" : pair.slice(eq + 1);
        if (key === "attempts") {
            const n = Number(value);
            if (!Number.isInteger(n) || n < 1) {
                throw new Error(`attempts は 1 以上の整数を指定してください: ${value}`);
            }
            attempts = n;
        } else {
            throw new Error(`未知の引数: ${pair}（attempts=<n> のみ受け付ける）`);
        }
    }
    return { taskDir, attempts };
}

/**
 * タスクディレクトリ配下の `.md` ファイルを再帰収集する。
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function collectMarkdownFiles(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...(await collectMarkdownFiles(full)));
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
            out.push(full);
        }
    }
    return out.sort();
}

async function main() {
    let parsed;
    try {
        parsed = parseDoneArgs(process.argv.slice(2));
    } catch (error) {
        fail(error.message);
    }

    const { taskDir, attempts } = parsed;
    const metaPath = join(taskDir, "meta.yaml");
    const taskMdPath = join(taskDir, "task.md");
    if (!existsSync(metaPath)) fail(`meta.yaml が見つかりません: ${metaPath}`);
    if (!existsSync(taskMdPath)) fail(`task.md が見つかりません: ${taskMdPath}`);

    const meta = await readMeta(metaPath);
    const privateArtifacts = await findPrivateArtifacts(taskDir);
    if (privateArtifacts.length > 0) {
        fail(
            [
                "非公開またはrawの検証artifactがtask配下にあります。",
                `work/private-artifacts/${meta.id}/ へ移し、公開可能な記録だけを残してください:`,
                ...privateArtifacts.map((p) => `  - ${p}`),
            ].join("\n"),
        );
    }

    const node = process.execPath;
    run([
        node,
        join(SCRIPTS_DIR, "setMeta.mjs"),
        taskDir,
        "status=done",
        "verdict=PASS",
        `attempts=${attempts}`,
    ]);

    const prettierBin = join(REPO_ROOT, "node_modules", ".bin", "prettier");
    const prettierConfig = join(REPO_ROOT, ".prettierrc.json");
    const prettierIgnore = join(REPO_ROOT, ".prettierignore");
    const mdFiles = await collectMarkdownFiles(taskDir);
    if (mdFiles.length > 0 && existsSync(prettierBin)) {
        const prettierArgs = [prettierBin];
        if (existsSync(prettierConfig)) prettierArgs.push("--config", prettierConfig);
        if (existsSync(prettierIgnore)) prettierArgs.push("--ignore-path", prettierIgnore);
        prettierArgs.push("--write", ...mdFiles);
        run(prettierArgs);
    }

    run([node, join(SCRIPTS_DIR, "genIndex.mjs")]);
    run([node, join(SCRIPTS_DIR, "checkTasks.mjs")]);
    run([node, join(SCRIPTS_DIR, "genIndex.mjs"), "--check"]);

    console.log(
        `\n完了準備OK: ${meta.id}（status=done, verdict=PASS, attempts=${attempts}）— 変更ファイルと索引を確認してコミットしてください。`,
    );
}

if (import.meta.main) {
    await main();
}
