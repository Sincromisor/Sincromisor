#!/usr/bin/env node
/**
 * タスク実装用の隔離 worktree の構築・破棄と、マージ済みタスクブランチの整理を行う。
 * Node / Bun 両対応・依存ゼロ。
 *
 *   node scripts/eval/setupWorktree.mjs add <commit-sha>                         # 構築（detach HEAD）。worktree パスを stdout 最終行に出力
 *   node scripts/eval/setupWorktree.mjs add <sha> --branch <name>                # 名前付きブランチ上に worktree を構築（実装フェーズ用）
 *   node scripts/eval/setupWorktree.mjs remove <worktree-path>                   # 片付け（dirty なら拒否。安全網。ブランチは保持）
 *   node scripts/eval/setupWorktree.mjs remove <worktree-path> --discard         # dirty でも強制破棄（git worktree remove --force 相当）
 *   node scripts/eval/setupWorktree.mjs prune-branches [--base <ref>] [--apply]  # マージ済みの taskBranchPrefix ブランチを一覧・削除
 *
 * モード:
 *   - 既定（`--branch` 無し）: `git worktree add --detach <wt> <sha>`。評価フェーズ用。
 *   - `--branch <name>`: 実装フェーズ用。`remove` は worktree のみ削除しブランチは保持する。
 *   - `prune-branches`: `package.json` の `taskBranchPrefix`（既定 `codex/`）を持つローカルブランチのうち、
 *     基点（既定 `HEAD`）へマージ済みかつ使用中 worktree を持たないものを抽出する。既定はドライラン表示のみとし、
 *     `--apply` 指定時のみ `git branch -d` で安全に削除する。
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_CONFIG = {
    symlinks: ["node_modules", ".gate-cache"],
    copies: [".env"],
    taskBranchPrefix: "codex/",
};

function fail(msg) {
    console.error(`エラー: ${msg}`);
    process.exit(1);
}

/** @param {string[]} args @returns {string} */
function git(...args) {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function loadConfig(root) {
    try {
        const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
        const c = pkg.evalWorktree;
        const prefix =
            typeof pkg.taskBranchPrefix === "string" && pkg.taskBranchPrefix.trim() !== ""
                ? pkg.taskBranchPrefix
                : DEFAULT_CONFIG.taskBranchPrefix;
        if (!c || typeof c !== "object") return { ...DEFAULT_CONFIG, taskBranchPrefix: prefix };
        return {
            symlinks: Array.isArray(c.symlinks) ? c.symlinks.map(String) : DEFAULT_CONFIG.symlinks,
            copies: Array.isArray(c.copies) ? c.copies.map(String) : DEFAULT_CONFIG.copies,
            taskBranchPrefix: prefix,
        };
    } catch {
        return DEFAULT_CONFIG;
    }
}

/** 名前付きブランチが既にローカルに存在するか（`git worktree add` の -b 要否を決める）。 @param {string} name */
function branchExists(name) {
    try {
        execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], {
            stdio: "pipe",
        });
        return true;
    } catch {
        return false;
    }
}

/** @param {string} sha @param {string} [branch] */
function add(sha, branch) {
    const root = git("rev-parse", "--show-toplevel");
    let resolved = "";
    try {
        resolved = git("rev-parse", "--verify", `${sha}^{commit}`);
    } catch {
        fail(`コミットを解決できません: ${sha}`);
    }
    const short = resolved.slice(0, 12);

    const wt = mkdtempSync(join(tmpdir(), `eval-${short}-`));
    if (branch) {
        if (branchExists(branch)) {
            execFileSync("git", ["worktree", "add", wt, branch], { stdio: "pipe" });
            console.log(`branch: ${branch}（既存を checkout）`);
        } else {
            execFileSync("git", ["worktree", "add", "-b", branch, wt, resolved], { stdio: "pipe" });
            console.log(`branch: ${branch}（${short} を基点に新規作成）`);
        }
    } else {
        execFileSync("git", ["worktree", "add", "--detach", wt, resolved], { stdio: "pipe" });
    }

    const config = loadConfig(root);
    for (const rel of config.symlinks) {
        const src = join(root, rel);
        const dst = join(wt, rel);
        if (existsSync(src) && existsSync(dirname(dst)) && !existsSync(dst)) {
            symlinkSync(src, dst, "dir");
            console.log(`symlink: ${rel}`);
        }
    }
    for (const rel of config.copies) {
        const src = join(root, rel);
        const dst = join(wt, rel);
        if (existsSync(src) && existsSync(dirname(dst))) {
            // env/ のような分割設定ディレクトリもそのまま隔離 worktree へ複製する。
            if (statSync(src).isDirectory()) {
                cpSync(src, dst, { recursive: true });
            } else {
                copyFileSync(src, dst);
            }
            console.log(`copy: ${rel}`);
        }
    }

    console.log(
        branch
            ? `\n構築完了。作業後は eval:worktree remove ${wt} で worktree を片付けること（ブランチ ${branch} は保持される）。`
            : `\n構築完了。評価後は eval:worktree remove ${wt} で片付けること。`,
    );
    // オーケストレーター / エージェントがパスを機械的に拾えるよう最終行はパスのみ
    console.log(wt);
}

/**
 * worktree の `git status --porcelain` 出力（未追跡含む）と `--discard` 指定から、削除を拒否
 * すべきか判定する純粋関数。
 * @param {string} porcelain @param {boolean} discard
 * @returns {{ refuse: boolean, reason?: string }}
 */
export function decideRemoval(porcelain, discard) {
    const entries = porcelain
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.length > 0);
    if (entries.length === 0 || discard) return { refuse: false };
    const paths = entries.map((l) => l.slice(3));
    const reason =
        `worktree に未コミット/未追跡の変更があります（${entries.length} 件）。評価成果物の` +
        `喪失を防ぐため削除を拒否しました。main checkout の <task-dir> へ保全してから再実行するか、` +
        `破棄してよい場合は --discard を付けてください。\n保全すべきパス:\n` +
        paths.map((p) => `  - ${p}`).join("\n");
    return { refuse: true, reason };
}

/** @param {string} wtPath @param {boolean} discard */
function remove(wtPath, discard) {
    if (!existsSync(wtPath)) fail(`worktree が見つかりません: ${wtPath}`);
    const porcelain = execFileSync("git", ["-C", wtPath, "status", "--porcelain", "-uall"], {
        encoding: "utf8",
    }).trimEnd();
    const decision = decideRemoval(porcelain, discard);
    if (decision.refuse) fail(decision.reason ?? `worktree が dirty です: ${wtPath}`);
    execFileSync("git", ["worktree", "remove", "--force", wtPath], { stdio: "inherit" });
    console.log(`削除: ${wtPath}`);
}

/**
 * `git worktree list --porcelain` の出力から、現在 worktree に紐づいているブランチ名を抽出する。
 *
 * `prunable`（一時ディレクトリ消失済み）であっても、`git worktree prune` 前は `git branch -d` が
 * 失敗するため削除対象から除外し、呼び出し側で案内を出せるよう区別して返す。
 *
 * @param {string} porcelain
 * @returns {{ attached: Set<string>, prunable: Set<string> }}
 */
export function parseWorktreeBranches(porcelain) {
    const attached = new Set();
    const prunable = new Set();
    const blocks = porcelain.trim().split(/\n\n+/);
    for (const block of blocks) {
        if (!block.trim()) continue;
        let branchName = null;
        let isPrunable = false;
        for (const line of block.split("\n")) {
            if (line.startsWith("branch refs/heads/")) {
                branchName = line.slice("branch refs/heads/".length).trim();
            } else if (line.startsWith("prunable ")) {
                isPrunable = true;
            }
        }
        if (branchName) {
            attached.add(branchName);
            if (isPrunable) prunable.add(branchName);
        }
    }
    return { attached, prunable };
}

/**
 * マージ済みブランチ一覧と worktree 使用状況から、安全に削除できるタスクブランチを選別する純粋関数。
 *
 * @param {{ mergedBranches: string[], attachedBranches: Set<string>, prefix: string }} input
 * @returns {{ deletable: string[], skippedInWorktree: string[] }}
 */
export function selectPrunableBranches({ mergedBranches, attachedBranches, prefix }) {
    const deletable = [];
    const skippedInWorktree = [];
    for (const name of mergedBranches) {
        if (!name.startsWith(prefix)) continue;
        if (attachedBranches.has(name)) {
            skippedInWorktree.push(name);
        } else {
            deletable.push(name);
        }
    }
    deletable.sort();
    skippedInWorktree.sort();
    return { deletable, skippedInWorktree };
}

/**
 * マージ済みの `taskBranchPrefix` ブランチを一覧表示し、`--apply` 時のみ `git branch -d` で削除する。
 * @param {string} base
 * @param {boolean} apply
 */
function pruneBranches(base, apply) {
    const root = git("rev-parse", "--show-toplevel");
    let resolvedBase = "";
    try {
        resolvedBase = git("rev-parse", "--verify", `${base}^{commit}`);
    } catch {
        fail(`基点コミットまたはブランチを解決できません: ${base}`);
    }

    const { taskBranchPrefix } = loadConfig(root);
    const mergedRaw = git("for-each-ref", "--format=%(refname:short)", `--merged=${resolvedBase}`, "refs/heads");
    const mergedBranches = mergedRaw ? mergedRaw.split("\n").map((s) => s.trim()).filter(Boolean) : [];
    const wtPorcelain = execFileSync("git", ["worktree", "list", "--porcelain"], {
        encoding: "utf8",
    });
    const { attached, prunable } = parseWorktreeBranches(wtPorcelain);
    const { deletable, skippedInWorktree } = selectPrunableBranches({
        mergedBranches,
        attachedBranches: attached,
        prefix: taskBranchPrefix,
    });

    console.log(
        `=== タスクブランチ整理 ${apply ? "[APPLY]" : "[DRY-RUN]"} (prefix=${taskBranchPrefix}, base=${base}) ===`,
    );
    if (skippedInWorktree.length > 0) {
        console.log(`worktree 紐づきのため除外（${skippedInWorktree.length} 件）:`);
        for (const b of skippedInWorktree) {
            const note = prunable.has(b) ? "（prunable: git worktree prune 後に削除可）" : "";
            console.log(`  - ${b}${note}`);
        }
    }

    if (deletable.length === 0) {
        console.log("削除対象のマージ済みタスクブランチはありません。");
        return;
    }

    console.log(`対象ブランチ（${deletable.length} 件）:`);
    for (const b of deletable) console.log(`  - ${b}`);

    if (!apply) {
        console.log("\nドライラン完了。削除を実行するには --apply を指定してください。");
        return;
    }

    for (const b of deletable) {
        execFileSync("git", ["branch", "-d", b], { stdio: "inherit" });
    }
    console.log(`\n削除完了: ${deletable.length} 件のブランチを整理しました。`);
}

/**
 * CLI 引数を解釈する純粋関数。
 * @param {string[]} args
 * @returns {{ cmd: "add", target: string, branch?: string }
 *   | { cmd: "remove", target: string, discard: boolean }
 *   | { cmd: "prune-branches", base: string, apply: boolean }
 *   | { cmd: "usage" }}
 */
export function parseArgs(args) {
    const discard = args.includes("--discard");
    const apply = args.includes("--apply");
    let branch;
    let base;
    let sawBranchFlag = false;
    let sawBaseFlag = false;
    const positional = [];

    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--branch") {
            sawBranchFlag = true;
            branch = args[i + 1];
            i++;
            continue;
        }
        if (a === "--base") {
            sawBaseFlag = true;
            const next = args[i + 1];
            if (next && !next.startsWith("--")) {
                base = next;
                i++;
            }
            continue;
        }
        if (a.startsWith("--base=")) {
            sawBaseFlag = true;
            base = a.slice("--base=".length).trim() || undefined;
            continue;
        }
        if (a.startsWith("--")) continue;
        positional.push(a);
    }

    const [cmd, target] = positional;
    if (cmd === "add" && target && positional.length === 2) {
        if (sawBranchFlag && !branch) return { cmd: "usage" };
        return branch ? { cmd: "add", target, branch } : { cmd: "add", target };
    }
    if (cmd === "remove" && target && positional.length === 2) {
        return { cmd: "remove", target, discard };
    }
    if (cmd === "prune-branches" && positional.length === 1) {
        if (sawBaseFlag && !base) return { cmd: "usage" };
        return { cmd: "prune-branches", base: base ?? "HEAD", apply };
    }
    return { cmd: "usage" };
}

const USAGE =
    "使い方: setupWorktree.mjs add <commit-sha> [--branch <name>] | remove <worktree-path> [--discard] | prune-branches [--base <ref>] [--apply]";

function main() {
    const parsed = parseArgs(process.argv.slice(2));
    if (parsed.cmd === "add") {
        add(parsed.target, parsed.branch);
    } else if (parsed.cmd === "remove") {
        remove(parsed.target, parsed.discard);
    } else if (parsed.cmd === "prune-branches") {
        pruneBranches(parsed.base, parsed.apply);
    } else {
        fail(USAGE);
    }
}

if (import.meta.main) {
    main();
}
