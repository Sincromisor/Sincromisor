/** CLI境界で公開順序と入力検証を確認する。 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const builtTag = (calls) =>
  calls
    .find((c) => c[1] === "buildx" && c[2] === "build")
    .find((arg) => arg.includes("sincro-rtc:"))
    .split(":")
    .at(-1);
const expectedRefs = [
  "sincro-rtc:latest",
  "sincro-frontend:latest",
  "vector:0.63.0",
  "victoria-logs:v1.56.0",
  "agent-server:latest",
].map((ref) => `ghcr.io/sincromisor/${ref}`);

test("全Dockerfileの最終ステージがSincromisorのソースラベルを持つ", () => {
  const dockerfiles = execFileSync(
    "git",
    ["ls-files", "-z", "Docker/**/Dockerfile"],
    {
      encoding: "utf8",
    },
  )
    .split("\0")
    .filter(Boolean);
  assert(dockerfiles.length > 0);
  for (const dockerfile of dockerfiles) {
    const finalStage = readFileSync(dockerfile, "utf8")
      .split(/^FROM\s+/im)
      .at(-1);
    assert.match(
      finalStage,
      /^LABEL[ \t]+org\.opencontainers\.image\.source="?https:\/\/github\.com\/Sincromisor\/Sincromisor"?(?:\s|$)/m,
      dockerfile,
    );
  }
});

/** テストごとに外部コマンドと呼出し記録を隔離し、終了時に一時ファイルを回収する。 */
function mockCli(t) {
  const dir = mkdtempSync(join(tmpdir(), "sincromisor-publish-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // ビルド記録は実際の作業ツリーから隔離し、同一テストの複数回の実行で共有する。
  const project = join(dir, "project");
  mkdirSync(join(project, "scripts"), { recursive: true });
  for (const file of [
    "package.json",
    "scripts/publish-images.mjs",
    "scripts/config-release.mjs",
    "scripts/docker-storage.mjs",
    "scripts/docker-capacity.mjs",
    "scripts/docker-images-audit.mjs",
    "scripts/image-publish-targets.mjs",
  ])
    copyFileSync(resolve(file), join(project, file));
  for (const tool of ["git", "docker", "gh", "tar", "df", "curl", "go"])
    copyFileSync(
      resolve("scripts/tests/fixtures/publish-command.cjs"),
      join(dir, tool),
    );
  copyFileSync(
    resolve("scripts/tests/fixtures/mock-release.cjs"),
    join(dir, "mock-release.cjs"),
  );
  const callsFile = join(dir, "calls");
  return (args, mode = "") => {
    writeFileSync(callsFile, "");
    const [program, ...argv] = args[0].includes(":")
      ? ["npm", "run", args[0], "--", ...args.slice(1)]
      : [process.execPath, "scripts/publish-images.mjs", ...args];
    const result = spawnSync(program, argv, {
      cwd: project,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        XDG_STATE_HOME: dir,
        DOCKER_HOST: undefined,
        BUILDX_BUILDER: undefined,
        CALLS: callsFile,
        MODE: mode,
        NODE_TEST_CONTEXT: undefined,
      },
      encoding: "utf8",
    });
    const calls = readFileSync(callsFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse);
    return { result, calls };
  };
}

const writes = (calls) =>
  calls.filter(
    (c) => c.includes("push") || c.includes("create") || c.includes("DELETE"),
  );

test("npmのビルドと公開で同じ履歴タグを使い、再送時にもビルドしない", (t) => {
  const invoke = mockCli(t);
  const build = invoke(["images:build"]);
  assert.equal(build.result.status, 0, build.result.stderr);
  assert.deepEqual(writes(build.calls), []);
  const refs = build.calls
    .filter((c) => c[1] === "buildx" && c[2] === "build")
    .map((c) => c[c.indexOf("-t") + 1]);
  const tag = refs[0].split(":").at(-1);
  assert.match(tag, /^\d{8}t\d{6}-a{12}$/);
  assert.deepEqual(
    refs,
    expectedRefs.map((ref) => ref.replace(/:[^:]+$/, `:${tag}`)),
  );

  const release = ["images:release"];
  for (const mode of ["other-head", "bad-revision", "bad-arch"]) {
    const failed = invoke(release, mode);
    assert.equal(failed.result.status, 1, mode);
    assert.deepEqual(writes(failed.calls), [], mode);
  }
  assert.equal(invoke(release, "fail-push").result.status, 1);
  const sent = invoke(release);
  assert.equal(sent.result.status, 0, sent.result.stderr);
  assert(!sent.calls.some((c) => c[2] === "build"));
  assert.deepEqual(
    sent.calls.filter((c) => c[1] === "push").map((c) => c[2]),
    refs,
  );
  assert.deepEqual(
    sent.calls.filter((c) => c[1] === "--config").map((c) => c.at(-1)),
    expectedRefs,
  );
});

test("再ビルド失敗後に前の履歴タグを自動公開しない", (t) => {
  const invoke = mockCli(t);
  const build = invoke(["build"]);
  assert.equal(build.result.status, 0);
  const historyTag = builtTag(build.calls);
  assert.equal(invoke(["build"], "fail-build").result.status, 1);
  const failed = invoke(["release"]);
  assert.equal(failed.result.status, 1);
  assert.match(failed.result.stderr, /images:build/);
  assert.deepEqual(writes(failed.calls), []);
  const explicit = invoke(["images:release", historyTag]);
  assert.equal(explicit.result.status, 0, explicit.result.stderr);
  assert(
    explicit.calls.some(
      (c) => c[1] === "push" && c[2].endsWith(`:${historyTag}`),
    ),
  );
});

test("サブディレクトリとDockerfile省略・相対指定を解決して全件ビルド後に指定タグを更新する", (t) => {
  const { result, calls } = mockCli(t)(["publish"]);
  assert.equal(result.status, 0, result.stderr);
  const compose = calls.find((c) => c[1] === "compose");
  assert.equal(compose[compose.indexOf("--profile") + 1], "*");
  const source = compose[compose.indexOf("--project-directory") + 1];
  const builds = calls.filter((c) => c[1] === "buildx" && c[2] === "build");
  assert.equal(builds.length, 5);
  const vector = builds.find((c) => c.some((a) => a.includes("vector:")));
  assert.equal(vector.at(-1), join(source, "Docker/logging/vector"));
  assert.equal(
    vector[vector.indexOf("-f") + 1],
    join(source, "Docker/logging/vector/Dockerfile"),
  );
  const agent = builds.find((c) => c.some((a) => a.includes("agent-server:")));
  assert.equal(agent.at(-1), join(source, "sincromisor-server/agent-server"));
  assert.equal(
    agent[agent.indexOf("-f") + 1],
    join(source, "Docker/agent-server/Dockerfile"),
  );
  assert(builds[0].includes("SINCRO_USER_ID=sincromisor"));
  assert(
    calls.indexOf(builds.at(-1)) < calls.findIndex((c) => c[1] === "push"),
  );
  assert.deepEqual(
    writes(calls).map((c) =>
      c[1] === "push" ? "push" : c[0] === "gh" ? "release" : "tag",
    ),
    [...Array(5).fill("push"), ...Array(5).fill("tag"), "release"],
  );
  assert.deepEqual(
    calls.filter((c) => c[3] === "create").map((c) => c[c.indexOf("-t") + 1]),
    expectedRefs,
  );
  assert.deepEqual(
    calls.filter((c) => c[1] === "--config").map((c) => c.at(-1)),
    expectedRefs,
  );
  for (const ref of expectedRefs)
    assert(calls.some((c) => c[3] === "inspect" && c[4] === ref));
  assert(!writes(calls).some((c) => c.some((a) => a.includes("hashicorp"))));
  assert(
    !calls.some(
      (c) =>
        c.includes("ghcr.io/sincromisor/vector:latest") ||
        c.includes("ghcr.io/sincromisor/victoria-logs:latest"),
    ),
  );
});

test("公開失敗時に停止し、全件送信前には配布タグを変えない", (t) => {
  const invoke = mockCli(t);
  for (const mode of ["fail-build", "bad-revision", "bad-arch"]) {
    const { result, calls } = invoke(["publish"], mode);
    assert.equal(result.status, 1, mode);
    assert.deepEqual(writes(calls), [], mode);
  }
  const historyTag = builtTag(invoke(["build"]).calls);
  const failedPush = invoke(["push", historyTag], "fail-push");
  assert.equal(failedPush.result.status, 1);
  assert(!failedPush.calls.some((c) => c.includes("create")));
  for (const mode of ["fail-tag", "bad-digest", "fail-anon"]) {
    const { result } = invoke(["publish"], mode);
    assert.equal(result.status, 1, mode);
  }
  const resumed = invoke(["push", historyTag]);
  assert.equal(resumed.result.status, 0, resumed.result.stderr);
  assert(
    resumed.calls
      .filter((c) => c[1] === "push")
      .every((c) => c[2].endsWith(`:${historyTag}`)),
  );
  assert(!resumed.calls.some((c) => c[2] === "build"));
});

test("展開元外・リンク逸脱・想定外公開先・未対応ビルド機能を操作前に拒否する", (t) => {
  const invoke = mockCli(t);
  for (const mode of [
    "outside-context",
    "prefix-context",
    "outside-dockerfile",
    "absolute-dockerfile",
    "link-context",
    "link-dockerfile",
    "missing-dockerfile",
    "directory-dockerfile",
    "remote-context",
    "extra-feature",
    "inline-dockerfile",
    "foreign-registry",
    "foreign-namespace",
    "digest-image",
    "invalid-tag",
    "empty",
  ]) {
    const { result, calls } = invoke(["publish"], mode);
    assert.equal(result.status, 1, mode);
    assert(!calls.some((c) => c[2] === "build"), mode);
    assert.deepEqual(writes(calls), [], mode);
  }
  const inside = invoke(["plan"], "inside-link");
  assert.equal(inside.result.status, 0, inside.result.stderr);
});

test("固定タグを含む現行パッケージと他リポジトリの削除を保護する", (t) => {
  const invoke = mockCli(t);
  for (const name of [
    "sincro-rtc",
    "vector",
    "victoria-logs",
    "agent-server",
    "other",
    "missing",
  ]) {
    const { result, calls } = invoke(["delete-retired", "retired-image", name]);
    assert.equal(result.status, 1, name);
    assert.deepEqual(writes(calls), [], "全対象の検証前に削除しない");
  }
  const deleted = invoke(["delete-retired", "retired-image"]);
  assert.equal(deleted.result.status, 0, deleted.result.stderr);
  assert.deepEqual(writes(deleted.calls), [
    [
      "gh",
      "api",
      "--method",
      "DELETE",
      "/orgs/Sincromisor/packages/container/retired-image",
    ],
  ]);
  const inventory = invoke(["inventory"]);
  assert.equal(inventory.result.status, 0, inventory.result.stderr);
  assert.match(
    inventory.result.stdout,
    /"name": "vector",[\s\S]*?"current": true/,
  );
});

test("既定で全件の匿名取得確認後だけローカル履歴タグを削除する", (t) => {
  const invoke = mockCli(t);
  const { result, calls } = invoke(["publish"]);
  assert.equal(result.status, 0, result.stderr);
  const removals = calls.filter(
    (c) => c[0] === "docker" && c[1] === "image" && c[2] === "rm",
  );
  assert.equal(removals.length, 5);
  const lastAnonIndex = calls.findLastIndex(
    (c) => c[0] === "docker" && c[1] === "--config",
  );
  const firstRemovalIndex = calls.indexOf(removals[0]);
  assert(
    lastAnonIndex >= 0 && firstRemovalIndex > lastAnonIndex,
    "匿名取得確認より前にローカル履歴タグを削除しない",
  );
  for (const call of removals) {
    assert(!call.includes("--force") && !call.includes("-f"));
    assert.match(call[3], /^ghcr\.io\/sincromisor\/[^:]+:\d{8}t\d{6}-a{12}$/);
  }

  const failed = invoke(["publish", "--prune-local"], "fail-anon");
  assert.equal(failed.result.status, 1);
  assert.equal(
    failed.calls.filter(
      (c) => c[0] === "docker" && c[1] === "image" && c[2] === "rm",
    ).length,
    0,
  );

  const invalid = invoke(["plan", "--prune-local"]);
  assert.equal(invalid.result.status, 1);
});

test("保持指定、容量不足、稼働中マニフェストを保護する", (t) => {
  const invoke = mockCli(t);
  const kept = invoke(["publish", "--keep-local"]);
  assert.equal(kept.result.status, 0, kept.result.stderr);
  assert(!kept.calls.some((c) => c[2] === "rm"));
  const low = invoke(["build"], "low");
  assert.equal(low.result.status, 1);
  assert.match(low.result.stderr, /容量不足/);
  assert(!low.calls.some((c) => c[2] === "build"));
  const busy = invoke(["publish"], "busy");
  assert.equal(busy.result.status, 0, busy.result.stderr);
  assert.equal(busy.calls.filter((c) => c[2] === "rm").length, 4);
  assert(!busy.calls.some((c) => c[2] === "rm" && c[3].includes("vector:")));
});

test("サービス未指定のビルドはDockerに触れず全件ビルドの入口を案内する", (t) => {
  const invoke = mockCli(t);
  for (const args of [["images:build:local"], ["images:storage", "build"]]) {
    const { result, calls } = invoke(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /npm run images:build/);
    assert.match(result.stderr, /npm run images:build:local -- <サービス名/);
    assert.deepEqual(calls, []);
  }
});

test("個別ビルドは明示したサービスだけを処理し、取得は対象を省略できる", (t) => {
  const invoke = mockCli(t);
  const build = invoke(["images:build:local", "frontend", "rtc"]);
  assert.equal(build.result.status, 0, build.result.stderr);
  assert.deepEqual(
    build.calls.filter((c) => c[2] === "build").map((c) => c.at(-1)),
    ["frontend", "rtc"],
  );
  const pull = invoke(["images:storage", "pull"]);
  assert.equal(pull.result.status, 0, pull.result.stderr);
  assert.deepEqual(
    pull.calls.filter((c) => c[2] === "pull").map((c) => c.at(-1)),
    ["rtc", "frontend", "vector", "logs", "consul"],
  );
});

test("日次回収は許可制で、Composeの取得・ビルドにも容量検査を適用する", (t) => {
  const invoke = mockCli(t);
  const denied = invoke(["images:storage", "maintain", "--apply"]);
  assert.equal(denied.result.status, 1);
  assert.match(denied.result.stderr, /未許可/);
  const enabled = invoke(["images:storage", "enable"]);
  assert.equal(enabled.result.status, 0, enabled.result.stderr);
  const blocked = invoke(["images:storage", "build", "rtc", "frontend"], "low");
  assert.equal(blocked.result.status, 1);
  assert.match(blocked.result.stderr, /容量不足/);
  assert(!blocked.calls.some((c) => c[2] === "build"));
  for (const operation of ["build", "pull"]) {
    const { result, calls } = invoke(["images:storage", operation, "rtc"]);
    assert.equal(result.status, 0, result.stderr);
    const index = calls.findIndex(
      (c) => c[1] === "compose" && c[2] === operation,
    );
    assert(index > 0);
    assert.equal(calls[index].at(-1), "rtc");
    assert(calls.slice(0, index).some((c) => c[0] === "df"));
    assert(calls.slice(index + 1).some((c) => c[0] === "df"));
  }
});

test("設定ツールの公開失敗を同じタグから再開し、既存の異なる資産を上書きしない", (t) => {
  const invoke = mockCli(t);
  const build = invoke(["build"]);
  assert.equal(build.result.status, 0, build.result.stderr);
  const tag = builtTag(build.calls);
  assert(build.calls.some((c) => c[0] === "go" && c.includes("build")));
  for (const mode of [
    "missing-sha",
    "fail-gh",
    "partial",
    "broken-download",
    "other-tag",
    "other-binary",
  ]) {
    const { result, calls } = invoke(["release"], mode);
    assert.equal(result.status, 1, mode);
    assert(!calls.some((c) => c[2] === "rm" || c.includes("--clobber")));
    if (["missing-sha", "other-tag", "other-binary"].includes(mode))
      assert.deepEqual(writes(calls), []);
    if (mode === "broken-download")
      assert(
        calls.some((c) => c[0] === "gh" && c[2] === "upload" && c[3] === tag),
      );
  }
  const { result, calls } = invoke(["release"]);
  assert.equal(result.status, 0, result.stderr);
  assert(
    !calls.some((c) => c[0] === "go" || (c[0] === "gh" && c[2] === "create")),
  );
  assert.equal(
    calls.filter((c) => c[0] === "curl" && c.at(-1).includes(tag)).length,
    2,
  );
});
