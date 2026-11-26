import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const SET_META = fileURLToPath(new URL("../setMeta.mjs", import.meta.url));
const MIGRATE = fileURLToPath(new URL("../migrateReviewedSha.mjs", import.meta.url));

let tmp;
let metaPath;

const BASE_META = `id: task-260101000000-fixture
title: Fixture
category: chore
status: open
depends_on: []
superseded_by: null
review: null
reviewed_sha: null
verdict: null
attempts: 0
created_at: null
closed_at: null
`;

beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), "kit-setmeta-"));
    metaPath = join(tmp, "tasks", "chore", "task-260101000000-fixture", "meta.yaml");
    await mkdir(dirname(metaPath), { recursive: true });
    await writeFile(metaPath, BASE_META, "utf8");
});
afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
});

async function writePkg(customFields) {
    const pkg = customFields ? { taskMeta: { customFields } } : { name: "x" };
    await writeFile(join(tmp, "package.json"), JSON.stringify(pkg), "utf8");
}

async function runSetMeta(...args) {
    const proc = spawnSync(process.execPath, [SET_META, ...args], {
        cwd: tmp,
        encoding: "utf8",
    });
    assert.ifError(proc.error);
    const meta = await readFile(metaPath, "utf8");
    return { code: proc.status ?? -1, meta };
}

test("宣言されていないキーは既定で拒否される（タイポ保護）", async () => {
    await writePkg();
    const { code, meta } = await runSetMeta(dirname(metaPath), "staus=done");
    assert.notEqual(code, 0);
    assert.equal(meta, BASE_META);
});

test("宣言済みカスタムフィールドは key=value で設定でき、削除もできる", async () => {
    await writePkg(["legacy_id"]);
    const set = await runSetMeta(dirname(metaPath), "legacy_id=TASK-42");
    assert.equal(set.code, 0);
    assert.ok(set.meta.includes("legacy_id: TASK-42"));
    const del = await runSetMeta(dirname(metaPath), "legacy_id=null");
    assert.equal(del.code, 0);
    assert.ok(!del.meta.includes("legacy_id"));
});

test("宣言外の既存 custom field は触らず保持する", async () => {
    await writePkg(["legacy_id"]);
    await writeFile(metaPath, `${BASE_META}external_ticket: ABC-123\n`, "utf8");
    const { code, meta } = await runSetMeta(dirname(metaPath), "legacy_id=X");
    assert.equal(code, 0);
    assert.ok(meta.includes("external_ticket: ABC-123"));
    assert.ok(meta.includes("legacy_id: X"));
});

function runMigrate(apply) {
    const args = apply ? [MIGRATE, "--apply"] : [MIGRATE];
    const proc = spawnSync(process.execPath, args, { cwd: tmp, encoding: "utf8" });
    assert.ifError(proc.error);
    return { code: proc.status ?? -1 };
}

const NO_SHA_META = `id: task-260101000000-fixture
title: Fixture
category: chore
status: open
depends_on: []
superseded_by: null
review: null
verdict: null
attempts: 0
created_at: null
closed_at: null
legacy_id: TASK-42
`;

test("移行スクリプト: dry-run は未付与 meta にファイルを書かない", async () => {
    await writeFile(metaPath, NO_SHA_META, "utf8");
    await writePkg();
    const { code } = runMigrate(false);
    assert.equal(code, 0);
    assert.equal(await readFile(metaPath, "utf8"), NO_SHA_META);
});

test("移行スクリプト: --apply で reviewed_sha のみ付与し extra は不変", async () => {
    await writeFile(metaPath, NO_SHA_META, "utf8");
    await writePkg();
    const { code } = runMigrate(true);
    assert.equal(code, 0);
    assert.equal(await readFile(metaPath, "utf8"), `${BASE_META}legacy_id: TASK-42\n`);
});
