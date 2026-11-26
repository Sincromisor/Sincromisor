import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const GEN = fileURLToPath(new URL("../genCodex.mjs", import.meta.url));

let tmp;

beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "kit-gencodex-"));
});
afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
});

async function writeFileEnsured(path, content) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
}

/** genCodex.mjs を子プロセスで実行し、{ code, stdout, stderr } を返す。 */
function runGen(extraArgs = []) {
    const proc = spawnSync(process.execPath, [GEN, "--root", tmp, ...extraArgs], {
        encoding: "utf8",
    });
    assert.ifError(proc.error);
    return {
        code: proc.status ?? -1,
        stdout: proc.stdout ?? "",
        stderr: proc.stderr ?? "",
    };
}

/** 一時 .claude/ に command / agent の最小 source を仕込む。 */
async function seedSource() {
    await writeFileEnsured(
        join(tmp, ".claude", "commands", "alpha.md"),
        "---\nname: alpha\ndescription: alpha command\n---\n\nAlpha body.\n",
    );
    await writeFileEnsured(
        join(tmp, ".claude", "agents", "beta.md"),
        "---\nname: beta\ndescription: beta agent\ntools: Read\n---\n\nBeta body.\n",
    );
}

describe("gen:codex orphan 検出・prune", () => {
    test("source と生成物が一致すれば --check は orphan ゼロで通過（回帰なし）", async () => {
        await seedSource();
        const gen = runGen();
        assert.equal(gen.code, 0, gen.stderr);

        const check = runGen(["--check"]);
        assert.equal(check.code, 0, check.stderr);
        assert.ok(check.stdout.includes("すべて最新です"));
    });

    test("source 削除後 --check は当該 orphan を列挙して exit 1", async () => {
        await seedSource();
        runGen();

        // source を削除（生成物は残る → orphan になる）
        rmSync(join(tmp, ".claude", "commands", "alpha.md"));
        rmSync(join(tmp, ".claude", "agents", "beta.md"));

        const check = runGen(["--check"]);
        assert.equal(check.code, 1);
        assert.ok(check.stderr.includes("orphan"));
        assert.ok(check.stderr.includes(join(tmp, ".agents", "skills", "alpha", "SKILL.md")));
        assert.ok(check.stderr.includes(join(tmp, ".codex", "agents", "beta.toml")));
    });

    test("生成モードは marker 付き orphan を削除し空 skill ディレクトリも除去、再 --check で通過", async () => {
        await seedSource();
        runGen();

        rmSync(join(tmp, ".claude", "commands", "alpha.md"));
        rmSync(join(tmp, ".claude", "agents", "beta.md"));

        const gen = runGen();
        assert.equal(gen.code, 0, gen.stderr);
        assert.ok(gen.stdout.includes("orphan"));

        // orphan が消えている
        assert.equal(existsSync(join(tmp, ".agents", "skills", "alpha", "SKILL.md")), false);
        assert.equal(existsSync(join(tmp, ".agents", "skills", "alpha")), false); // 空ディレクトリも削除
        assert.equal(existsSync(join(tmp, ".codex", "agents", "beta.toml")), false);

        const check = runGen(["--check"]);
        assert.equal(check.code, 0, check.stderr);
    });

    test("marker 無し手書きファイルは検出・削除しない", async () => {
        await seedSource();
        runGen();

        // source を全削除
        rmSync(join(tmp, ".claude", "commands", "alpha.md"));
        rmSync(join(tmp, ".claude", "agents", "beta.md"));

        // marker を持たない手書きファイルを生成先に置く
        const handToml = join(tmp, ".codex", "agents", "handwritten.toml");
        const handSkill = join(tmp, ".agents", "skills", "manual", "SKILL.md");
        await writeFileEnsured(handToml, 'name = "handwritten"\n');
        await writeFileEnsured(handSkill, "---\nname: manual\n---\n\nhand written.\n");

        // --check は marker 付き orphan のみ検出（手書きは含まない）
        const check = runGen(["--check"]);
        assert.equal(check.code, 1);
        assert.ok(!check.stderr.includes("handwritten.toml"));
        assert.ok(!check.stderr.includes(join("manual", "SKILL.md")));

        // 生成しても手書きファイルは残る
        runGen();
        assert.equal(existsSync(handToml), true);
        assert.equal(existsSync(handSkill), true);
        // marker 付き orphan は消える
        assert.equal(existsSync(join(tmp, ".codex", "agents", "beta.toml")), false);
    });

    test("生成先ディレクトリ未作成なら orphan ゼロで --check 通過", async () => {
        await seedSource();
        // 生成せず（.codex / .agents は存在しない）に --check
        const check = runGen(["--check"]);
        // 生成物が無い → stale で fail するが orphan は出ない
        assert.ok(!check.stderr.includes("orphan"));
    });

    test("手書きファイル同居の skill ディレクトリは orphan 削除で巻き込まない", async () => {
        await seedSource();
        runGen();
        rmSync(join(tmp, ".claude", "commands", "alpha.md"));

        // alpha skill ディレクトリに marker 無しファイルを同居させる
        const sibling = join(tmp, ".agents", "skills", "alpha", "NOTES.md");
        await writeFile(sibling, "hand notes\n");

        runGen();
        // SKILL.md（orphan）は消えるが、同居の NOTES.md とディレクトリは残る
        assert.equal(existsSync(join(tmp, ".agents", "skills", "alpha", "SKILL.md")), false);
        assert.equal(existsSync(sibling), true);
        assert.equal(existsSync(join(tmp, ".agents", "skills", "alpha")), true);
    });
});
