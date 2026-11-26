import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
    decideRemoval,
    parseArgs,
    parseWorktreeBranches,
    selectPrunableBranches,
} from "../setupWorktree.mjs";

const SCRIPT = fileURLToPath(new URL("../setupWorktree.mjs", import.meta.url));

test("clean worktree（porcelain 空）は削除可", () => {
    assert.deepEqual(decideRemoval("", false), { refuse: false });
});

test("dirty かつ --discard 無しは削除を拒否し保全候補パスを理由に含む", () => {
    const porcelain = "?? acceptance/\n M scripts/eval/setupWorktree.mjs";
    const decision = decideRemoval(porcelain, false);
    assert.equal(decision.refuse, true);
    assert.ok(decision.reason.includes("acceptance/"));
    assert.ok(decision.reason.includes("scripts/eval/setupWorktree.mjs"));
    assert.ok(decision.reason.includes("--discard"));
});

test("dirty でも --discard 指定なら削除可", () => {
    assert.deepEqual(decideRemoval("?? acceptance/", true), { refuse: false });
});

test("空白のみ・末尾改行は dirty 扱いしない", () => {
    assert.deepEqual(decideRemoval("\n  \n", false), { refuse: false });
});

test("理由に検出件数を含む", () => {
    const porcelain = "?? acceptance/eval.test.mjs\n?? acceptance/fixtures/";
    const decision = decideRemoval(porcelain, false);
    assert.equal(decision.refuse, true);
    assert.ok(decision.reason.includes("2 件"));
});

test("parseArgs: add は既定で detach モード（branch 未指定）", () => {
    assert.deepEqual(parseArgs(["add", "abc123"]), { cmd: "add", target: "abc123" });
});

test("parseArgs: add --branch <name> はブランチモード（フラグ前後どちらでも解決）", () => {
    assert.deepEqual(parseArgs(["add", "abc123", "--branch", "task/foo"]), {
        cmd: "add",
        target: "abc123",
        branch: "task/foo",
    });
    assert.deepEqual(parseArgs(["add", "--branch", "task/foo", "abc123"]), {
        cmd: "add",
        target: "abc123",
        branch: "task/foo",
    });
});

test("parseArgs: add --branch に値が無い（末尾）は usage", () => {
    assert.deepEqual(parseArgs(["add", "abc123", "--branch"]), { cmd: "usage" });
});

test("parseArgs: remove は target と --discard を解決する", () => {
    assert.deepEqual(parseArgs(["remove", "/tmp/wt"]), {
        cmd: "remove",
        target: "/tmp/wt",
        discard: false,
    });
    assert.deepEqual(parseArgs(["remove", "/tmp/wt", "--discard"]), {
        cmd: "remove",
        target: "/tmp/wt",
        discard: true,
    });
});

test("parseArgs: prune-branches は既定 base=HEAD・apply=false とオプションを解決する", () => {
    assert.deepEqual(parseArgs(["prune-branches"]), {
        cmd: "prune-branches",
        base: "HEAD",
        apply: false,
    });
    assert.deepEqual(parseArgs(["prune-branches", "--base", "main", "--apply"]), {
        cmd: "prune-branches",
        base: "main",
        apply: true,
    });
    assert.deepEqual(parseArgs(["prune-branches", "--base=develop"]), {
        cmd: "prune-branches",
        base: "develop",
        apply: false,
    });
    assert.deepEqual(parseArgs(["prune-branches", "--base"]), { cmd: "usage" });
});

test("parseArgs: cmd 不明・target 欠落は usage", () => {
    assert.deepEqual(parseArgs([]), { cmd: "usage" });
    assert.deepEqual(parseArgs(["add"]), { cmd: "usage" });
    assert.deepEqual(parseArgs(["bogus", "x"]), { cmd: "usage" });
});

test("parseWorktreeBranches と selectPrunableBranches が使用中ブランチと接頭辞外を除外する", () => {
    const porcelain = [
        "worktree /repo",
        "HEAD 1111111",
        "branch refs/heads/main",
        "",
        "worktree /tmp/eval-active",
        "HEAD 2222222",
        "branch refs/heads/codex/task-active",
        "",
        "worktree /tmp/eval-stale",
        "HEAD 3333333",
        "branch refs/heads/codex/task-stale",
        "prunable gitdir file points to non-existent location",
        "",
    ].join("\n");

    const { attached, prunable } = parseWorktreeBranches(porcelain);
    assert.deepEqual([...attached].sort(), ["codex/task-active", "codex/task-stale", "main"]);
    assert.deepEqual([...prunable], ["codex/task-stale"]);

    const selected = selectPrunableBranches({
        mergedBranches: [
            "main",
            "feature/other",
            "codex/task-merged-1",
            "codex/task-active",
            "codex/task-stale",
        ],
        attachedBranches: attached,
        prefix: "codex/",
    });
    assert.deepEqual(selected.deletable, ["codex/task-merged-1"]);
    assert.deepEqual(selected.skippedInWorktree, ["codex/task-active", "codex/task-stale"]);
});

test("prune-branches CLI がドライランでは保持し --apply でマージ済みブランチのみ削除する", () => {
    const repo = mkdtempSync(join(tmpdir(), "setup-wt-prune-"));
    const wtActive = mkdtempSync(join(tmpdir(), "setup-wt-active-"));
    rmSync(wtActive, { recursive: true, force: true });

    const git = (...args) => {
        const res = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
        if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
        return res.stdout.trim();
    };

    try {
        git("init", "-b", "main");
        git("config", "user.name", "Tester");
        git("config", "user.email", "tester@example.invalid");
        writeFileSync(
            join(repo, "package.json"),
            JSON.stringify({ name: "tmp", taskBranchPrefix: "codex/" }),
        );
        git("add", "package.json");
        git("commit", "-m", "init");

        // マージ済みブランチ、worktree 使用中ブランチ、未マージブランチを用意する。
        git("branch", "codex/task-merged");
        git("worktree", "add", "-b", "codex/task-in-use", wtActive, "HEAD");
        git("checkout", "-b", "codex/task-unmerged");
        writeFileSync(join(repo, "unmerged.txt"), "work\n");
        git("add", "unmerged.txt");
        git("commit", "-m", "unmerged work");
        git("checkout", "main");

        // ドライランでは削除しない。
        const dry = spawnSync(process.execPath, [SCRIPT, "prune-branches"], {
            cwd: repo,
            encoding: "utf8",
        });
        assert.equal(dry.status, 0, dry.stderr);
        assert.ok(dry.stdout.includes("codex/task-merged"), dry.stdout);
        assert.ok(!dry.stdout.includes("codex/task-unmerged"), dry.stdout);
        assert.ok(git("branch", "--list", "codex/*").includes("codex/task-merged"));

        // --apply でマージ済みかつ未使用の codex/task-merged だけが削除される。
        const applied = spawnSync(process.execPath, [SCRIPT, "prune-branches", "--apply"], {
            cwd: repo,
            encoding: "utf8",
        });
        assert.equal(applied.status, 0, applied.stderr);
        const remaining = git("branch", "--list", "codex/*");
        assert.ok(!remaining.includes("codex/task-merged"), remaining);
        assert.ok(remaining.includes("codex/task-in-use"), remaining);
        assert.ok(remaining.includes("codex/task-unmerged"), remaining);
    } finally {
        spawnSync("git", ["worktree", "remove", "--force", wtActive], { cwd: repo });
        rmSync(wtActive, { recursive: true, force: true });
        rmSync(repo, { recursive: true, force: true });
    }
});
