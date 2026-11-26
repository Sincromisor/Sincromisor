import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { buildCloseCommitBody, readCommitTemplate } from "../lib.mjs";

let tmp;

beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "kit-close-body-"));
});
afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
});

const PASS = {
    id: "task-260101000000-fixture",
    verdict: "PASS",
    attempts: 1,
    taskDir: "tasks/chore/task-260101000000-fixture",
};
const FAIL = { ...PASS, verdict: "FAIL", attempts: 2 };

describe("buildCloseCommitBodyの既定本文", () => {
    test("任意成果物が存在しない場合は task.md のみを参照する一段落の日本語散文を生成する", () => {
        const body = buildCloseCommitBody(PASS);
        assert.ok(body.includes("最終判定をPASS（試行1回）として記録"));
        assert.ok(body.includes("`npm run tasks:check`で確認し"));
        assert.ok(body.includes("Refs: task-260101000000-fixture"));
        assert.ok(body.includes("`tasks/chore/task-260101000000-fixture/task.md`を参照"));
        assert.ok(!body.includes("eval.md"));
        assert.ok(!body.includes("impl.md"));
        assert.equal(body.split("\n").length, 3);
    });

    test("実在する eval.md / impl.md がある場合のみ併記する", () => {
        const realTaskDir = join(tmp, "tasks", "chore", "task-260101000000-real");
        mkdirSync(realTaskDir, { recursive: true });
        writeFileSync(join(realTaskDir, "task.md"), "# task\n");
        writeFileSync(join(realTaskDir, "impl.md"), "# impl\n");

        const withImpl = buildCloseCommitBody({ ...PASS, taskDir: realTaskDir });
        assert.ok(withImpl.includes(`\`${realTaskDir}/task.md\`と\`${realTaskDir}/impl.md\`を参照`));
        assert.ok(!withImpl.includes("eval.md"));

        writeFileSync(join(realTaskDir, "eval.md"), "# eval\n");
        const withBoth = buildCloseCommitBody({ ...PASS, taskDir: realTaskDir });
        assert.ok(
            withBoth.includes(
                `\`${realTaskDir}/task.md\`、\`${realTaskDir}/eval.md\`、\`${realTaskDir}/impl.md\`を参照`,
            ),
        );
    });

    test("FAIL判定を一段落の日本語散文で生成する", () => {
        const body = buildCloseCommitBody(FAIL);
        assert.ok(body.includes("最終判定をFAIL（試行2回）として記録"));
        assert.ok(body.includes("Refs: task-260101000000-fixture"));
    });

    test("英語の項目ラベルを含まない", () => {
        const body = buildCloseCommitBody(PASS);
        assert.doesNotMatch(body, /^(Why|What|Verify|Risk|Verdict|Attempts):/m);
    });

    test("taskDir の末尾スラッシュは正規化される", () => {
        const body = buildCloseCommitBody({ ...PASS, taskDir: "tasks/chore/fixture/" });
        assert.ok(body.includes("`tasks/chore/fixture/task.md`を参照"));
        assert.ok(!body.includes("fixture//task.md"));
    });
});

describe("buildCloseCommitBody commitTemplate 展開", () => {
    test("既知プレースホルダ（{artifacts} 含む）を展開する", () => {
        const tpl = "v={verdict} a={attempts} id={id} dir={taskDir} refs={artifacts}";
        assert.equal(
            buildCloseCommitBody(PASS, tpl),
            "v=PASS a=1 id=task-260101000000-fixture dir=tasks/chore/task-260101000000-fixture refs=`tasks/chore/task-260101000000-fixture/task.md`",
        );
    });

    test("同一プレースホルダの複数出現をすべて展開する", () => {
        assert.equal(buildCloseCommitBody(PASS, "{verdict} {verdict}"), "PASS PASS");
    });

    test("未知プレースホルダは温存する", () => {
        assert.equal(
            buildCloseCommitBody(PASS, "{verdict} {unknown} {id}"),
            "PASS {unknown} task-260101000000-fixture",
        );
    });

    test("空文字テンプレートはそのまま空 body（既定にフォールバックしない）", () => {
        assert.equal(buildCloseCommitBody(PASS, ""), "");
    });
});

describe("readCommitTemplate", () => {
    test("package.json の taskClose.commitTemplate を読む", async () => {
        const pkg = join(tmp, "package.json");
        await writeFile(pkg, JSON.stringify({ taskClose: { commitTemplate: "Verdict: {verdict}" } }));
        assert.equal(await readCommitTemplate(pkg), "Verdict: {verdict}");
    });
    test("未設定なら null（既定 body にフォールバック）", async () => {
        const pkg = join(tmp, "package.json");
        await writeFile(pkg, JSON.stringify({ name: "x" }));
        assert.equal(await readCommitTemplate(pkg), null);
    });
    test("文字列でなければ null", async () => {
        const pkg = join(tmp, "package.json");
        await writeFile(pkg, JSON.stringify({ taskClose: { commitTemplate: 42 } }));
        assert.equal(await readCommitTemplate(pkg), null);
    });
    test("ファイルが無ければ null", async () => {
        assert.equal(await readCommitTemplate(join(tmp, "nope.json")), null);
    });
    test("パース失敗なら null", async () => {
        const pkg = join(tmp, "package.json");
        await writeFile(pkg, "{ not json");
        assert.equal(await readCommitTemplate(pkg), null);
    });
});
