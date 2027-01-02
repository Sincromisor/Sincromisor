/** コミット済みのCompose構成と公開計画を照合する。 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const script = resolve("scripts/publish-images.mjs");

test("コミット済み実Composeの全プロファイルから得た対象とplanが一致する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sincromisor-compose-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source");
  mkdirSync(source);
  execFileSync("git", [
    "archive",
    "--format=tar",
    `--output=${join(dir, "source.tar")}`,
    "HEAD",
  ]);
  execFileSync("tar", ["-xf", join(dir, "source.tar"), "-C", source]);
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("SINCRO_") &&
          !key.startsWith("COMPOSE_") &&
          key !== "DOCKER_DEFAULT_PLATFORM",
      ),
    ),
    SINCRO_ENV_DIR: "examples/env",
  };
  // 実設定を表示せず、コミット済みサンプルからbuildとimageだけを比較する。
  const config = JSON.parse(
    execFileSync(
      "docker",
      [
        "compose",
        "--project-directory",
        source,
        "--env-file",
        join(source, "examples/compose.env"),
        "-f",
        join(source, "compose.yml"),
        "--profile",
        "*",
        "config",
        "--format",
        "json",
      ],
      { env, encoding: "utf8" },
    ),
  );
  const expected = Object.entries(config.services)
    .filter(([, service]) => service.build)
    .map(
      ([name, service]) =>
        `${name}: ${service.image.includes(":") ? service.image : `${service.image}:latest`}`,
    )
    .sort();
  for (const engine of ["chibi", "irodori"]) {
    const name = `voice-synthesizer-${engine}`;
    expected.push(`${name}: ghcr.io/sincromisor/${name}:latest`);
  }
  expected.sort();
  const result = spawnSync(process.execPath, [script, "plan"], {
    env: {
      ...env,
      SINCRO_REGISTRY_NAME: "invalid.example/private",
      SINCRO_RECOGNIZER_LAYOUT: "cpu-chat",
      SINCRO_SYNTHESIZER_ENGINE: "chibi",
      COMPOSE_PROFILES: "rtc",
      NODE_TEST_CONTEXT: undefined,
    },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const actual = result.stdout.trim().split("\n").slice(2).sort();
  assert.deepEqual(actual, expected);
  for (const image of [
    "speech-recognizer-parakeet",
    "speech-recognizer-cpu",
    "voicevox",
    "voice-synthesizer",
    "voice-synthesizer-irodori",
    "voice-synthesizer-chibi",
  ])
    assert.equal(
      actual.filter((line) =>
        line.endsWith(` ghcr.io/sincromisor/${image}:latest`),
      ).length,
      1,
      image,
    );
  for (const name of [
    "agent-server",
    "log-observer",
    "vector",
    "victoria-logs",
  ])
    assert(actual.some((line) => line.startsWith(`${name}: `)));
  assert(!actual.some((line) => line.startsWith("llama-server:")));
});
