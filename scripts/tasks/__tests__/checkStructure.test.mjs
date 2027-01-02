import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = fileURLToPath(new URL("../checkStructure.mjs", import.meta.url));

async function createRepo(t) {
    const cwd = await mkdtemp(join(tmpdir(), "structure-check-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const git = (...args) => exec("git", args, { cwd });
    const write = async (relPath, content) => {
        const full = join(cwd, relPath);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, content);
    };
    const check = async (args = []) => {
        try {
            const output = await exec(process.execPath, [script, ...args], { cwd });
            return { code: 0, ...output };
        } catch (error) {
            return { code: error.code, stdout: error.stdout, stderr: error.stderr };
        }
    };
    await git("init", "-b", "main");
    await git("config", "user.name", "Structure Test");
    await git("config", "user.email", "structure@example.invalid");
    await git("config", "core.hooksPath", join(cwd, "no-hooks"));
    await write("sincromisor-frontend/src/ok.ts", "export const x = 1;\n");
    await write("sincromisor-server/svc/src/svc/ok.py", "X = 1\n");
    await git("add", ".");
    await git("-c", "commit.gpgsign=false", "commit", "-m", "baseline");
    return { cwd, git, write, check };
}

function pyCode(codeLines, header = "") {
    const body = Array.from({ length: codeLines }, (_, i) => `v_${i} = ${i}`).join("\n");
    return `${header}\n"""\nモジュール説明\n複数行 docstring\n"""\nimport os\nfrom pathlib import (\n    Path,\n)\n\n# コメント\n${body}\n`;
}

function goCode(codeLines, header = "") {
    const body = Array.from({ length: codeLines }, (_, i) => `var v${i} = ${i}`).join("\n");
    return `${header}\npackage demo\n\nimport (\n\t"fmt"\n)\n\n/*\nブロックコメント\n*/\n// 行コメント\n${body}\n`;
}

test("Python のコメント・docstring・import を除いたコード行 300 行まで通過し 301 行で失敗する", async (t) => {
    const repo = await createRepo(t);
    await repo.write("sincromisor-server/svc/src/svc/mod.py", pyCode(300));
    const ok = await repo.check();
    assert.equal(ok.code, 0, ok.stderr);

    await repo.write("sincromisor-server/svc/src/svc/mod.py", pyCode(301));
    const ng = await repo.check();
    assert.equal(ng.code, 1, ng.stderr);
    assert.match(ng.stderr, /exceed 300 code line\(s\)/);
});

test("Go のコード行 301 行を検出し、理由付き例外と純増拒否が機能する", async (t) => {
    const repo = await createRepo(t);
    await repo.write("sincromisor-server/sincro-rtc/internal/demo/big.go", goCode(305));
    assert.equal((await repo.check()).code, 1);

    await repo.write(
        "sincromisor-server/sincro-rtc/internal/demo/big.go",
        goCode(305, "// reason: structure-threshold-exception 固定状態表"),
    );
    assert.equal((await repo.check()).code, 0);
    await repo.git("add", ".");
    await repo.git("-c", "commit.gpgsign=false", "commit", "-m", "add go exception");

    // 既存例外ファイルを 1 行でも増やすと失敗
    await repo.write(
        "sincromisor-server/sincro-rtc/internal/demo/big.go",
        goCode(306, "// reason: structure-threshold-exception 固定状態表"),
    );
    const grown = await repo.check();
    assert.equal(grown.code, 1, grown.stderr);
    assert.match(grown.stderr, /exception file\(s\) grew beyond previous code line count/);
});

test("vendor・tests・_test.go は除外され、新規禁止ファイル名は拒否される", async (t) => {
    const repo = await createRepo(t);
    await repo.write("sincromisor-server/svc/vendor/big.py", pyCode(400));
    await repo.write("sincromisor-server/svc/tests/test_big.py", pyCode(400));
    await repo.write("sincromisor-server/sincro-rtc/internal/demo/big_test.go", goCode(400));
    assert.equal((await repo.check()).code, 0);

    await repo.write("sincromisor-server/svc/src/svc/audio_helpers.py", "X = 1\n");
    const badPy = await repo.check();
    assert.equal(badPy.code, 1);
    assert.match(badPy.stderr, /forbidden catch-all name/);
    await rm(join(repo.cwd, "sincromisor-server/svc/src/svc/audio_helpers.py"));

    await repo.write("sincromisor-server/sincro-rtc/internal/demo/utils.go", goCode(5));
    const badGo = await repo.check();
    assert.equal(badGo.code, 1);
    assert.match(badGo.stderr, /forbidden catch-all name/);
});

test("--frontend 指定時はフロントエンドのみ検査し、不正引数は拒否する", async (t) => {
    const repo = await createRepo(t);
    // バックエンドに基準超過があっても --frontend では無視してフロントエンドだけ確認する。
    await repo.write("sincromisor-server/svc/src/svc/too_big.py", pyCode(301));
    assert.equal((await repo.check()).code, 1);

    const feOnly = await repo.check(["--frontend"]);
    assert.equal(feOnly.code, 0, feOnly.stderr);
    assert.match(feOnly.stdout, /frontend-structure:/);
    assert.doesNotMatch(feOnly.stdout, /backend-structure:/);

    const feWithBase = await repo.check(["--frontend", "--base", "HEAD"]);
    assert.equal(feWithBase.code, 0, feWithBase.stderr);

    const badArg = await repo.check(["--unknown"]);
    assert.equal(badArg.code, 1);
    assert.match(badArg.stderr, /usage:/);
});
