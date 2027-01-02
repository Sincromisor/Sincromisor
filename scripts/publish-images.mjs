#!/usr/bin/env node
/**
 * 現行Composeの自作イメージをGHCRへ公開する。Node.js、Git、Docker、ghを使う。
 * コミット済みソースだけを一時展開し、運用中の.env、辞書、キャッシュを混入させない。
 * buildで全件成功した履歴タグを作業ツリー内に保存し、releaseで同じイメージを送信する。
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  docker,
  guardedBuild,
  recover,
  withStorage,
} from "./docker-capacity.mjs";
import { collectExpired, maintain } from "./docker-storage.mjs";
import {
  buildConfig,
  preflightConfig,
  publishConfig,
} from "./config-release.mjs";
import { registry, targets } from "./image-publish-targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const tagFile = join(root, "work", "container-release-tag");
const historyTag = /^\d{8}t\d{6}-[a-f0-9]{12}$/;

const repository = "Sincromisor/Sincromisor";
const rawArgs = process.argv.slice(2);
const keepLocal = rawArgs.includes("--keep-local");
const [command = "plan", ...names] = rawArgs.filter(
  (arg) => !["--prune-local", "--keep-local"].includes(arg),
);
const builds = command === "build" || command === "publish";
const sendsBuilt = command === "release" || command === "push";
const publishes = sendsBuilt || command === "publish";

/** シェルを介さず実行し、失敗した段階で停止する。認証情報は出力しない。 */
function run(program, args, options = {}) {
  return execFileSync(program, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
}

/** ghのページ送りで全件取得する。失敗を空の一覧として扱わない。 */
function packages() {
  return JSON.parse(
    run("gh", [
      "api",
      "--paginate",
      "--slurp",
      "/orgs/Sincromisor/packages?package_type=container&per_page=100",
    ]),
  ).flat();
}

/** 全イメージのビルドを完了してから呼び出し元へ戻す。Compose指定タグはまだ変更しない。 */
function buildImages(images, release, storage) {
  const record = { phase: "building", sha: release.sha, ids: {} };
  storage.state.releases[release.tag] = record;
  storage.save();
  for (const { image, build } of images) {
    const args = Object.entries(build.args ?? {}).flatMap(([key, value]) => [
      "--build-arg",
      `${key}=${value}`,
    ]);
    console.log(`ビルド: ${image}:${release.tag}`);
    guardedBuild(storage, image, true, () =>
      run(
        "docker",
        [
          "buildx",
          "build",
          "--builder",
          "default",
          "--pull",
          "--load",
          "--platform",
          "linux/amd64",
          "--label",
          `org.opencontainers.image.source=https://github.com/${repository}`,
          "--label",
          `org.opencontainers.image.revision=${release.sha}`,
          "--label",
          `org.opencontainers.image.created=${release.created}`,
          "-f",
          build.dockerfile,
          ...(build.target ? ["--target", build.target] : []),
          "-t",
          `${image}:${release.tag}`,
          ...args,
          build.context,
        ],
        { stdio: "inherit" },
      ),
    );
    const ref = image + ":" + release.tag;
    record.ids[ref] = docker("image", "inspect", "--format", "{{.Id}}", ref);
    storage.save();
  }
  record.phase = "ready";
  storage.save();
}

/** 全履歴タグの送信成功後にCompose指定タグを更新し、配布先のダイジェスト一致を確認する。 */
function publishImages(images, tag, storage) {
  const ids = {};
  // buildで作った全対象が揃うまで送信しない。別コミットや別アーキテクチャの混在も拒否する。
  const sha = run("git", ["rev-parse", "HEAD"]).trim();
  const release = { root, repository, tag, sha };
  preflightConfig(release, run);
  for (const { image } of images) {
    const [local] = JSON.parse(
      run("docker", ["image", "inspect", `${image}:${tag}`]),
    );
    ids[image + ":" + tag] = local.Id;
    if (
      !/^sha256:[a-f0-9]{64}$/.test(local.Id) ||
      local.Config.Labels?.["org.opencontainers.image.revision"] !== sha ||
      local.Os !== "linux" ||
      local.Architecture !== "amd64"
    )
      throw new Error(`公開元が不一致: ${image}:${tag}`);
  }
  // 再送時も途中の失敗でローカル履歴を失わないよう、送信前に保持を確定する。
  const record = { phase: "sending", ids };
  storage.state.releases[tag] = record;
  storage.save();
  for (const { image } of images)
    run("docker", ["push", `${image}:${tag}`], { stdio: "inherit" });
  // GHCRには複数イメージを一括切替する機能がない。失敗時は同じ履歴タグから再実行する。
  for (const { image, tag: composeTag } of images) {
    run(
      "docker",
      [
        "buildx",
        "imagetools",
        "create",
        "--prefer-index=false",
        "-t",
        `${image}:${composeTag}`,
        `${image}:${tag}`,
      ],
      { stdio: "inherit" },
    );
    const digest = (ref) =>
      run("docker", [
        "buildx",
        "imagetools",
        "inspect",
        ref,
        "--format",
        "{{json .Manifest.Digest}}",
      ]);
    if (digest(`${image}:${tag}`) !== digest(`${image}:${composeTag}`))
      throw new Error(`公開先の不一致: ${image}`);
    console.log(
      `公開確認: ${image}:${composeTag} ${digest(`${image}:${composeTag}`).trim()}`,
    );
  }
  verifyAnonymous(images);
  publishConfig(release, run);
  // 公開結果と後片付けを分け、途中で止まっても残ったタグだけ再判定できるようにする。
  record.phase = keepLocal ? "kept" : "published";
  // 同じコミットの再試行が公開まで完了した場合だけ、未完成だった試行を猶予付きで整理する。
  // 送信を再開できる一式や明示保持した履歴は残す。
  for (const previous of Object.values(storage.state.releases)) {
    if (previous.phase === "building" && previous.sha === sha) {
      previous.phase = "superseded";
      previous.time = Date.now();
    }
  }
  storage.save();
  if (!keepLocal) {
    if (existsSync(tagFile) && readFileSync(tagFile, "utf8").trim() === tag)
      rmSync(tagFile);
    collectExpired(storage, true, tag);
  }
}

/** 保存済み認証を使わず、Compose指定タグを匿名利用者が取得できることを確認する。 */
function verifyAnonymous(images) {
  const anonymous = mkdtempSync(join(tmpdir(), "sincromisor-anonymous-"));
  try {
    for (const { image, tag: composeTag } of images) {
      run("docker", [
        "--config",
        anonymous,
        "manifest",
        "inspect",
        `${image}:${composeTag}`,
      ]);
      console.log(`匿名取得確認: ${image}:${composeTag}`);
    }
  } finally {
    rmSync(anonymous, { recursive: true, force: true });
  }
}

/** 現行対象を保護し、リポジトリに紐付く明示指定の旧パッケージだけを削除する。 */
function deleteRetired(images, remote) {
  if (!names.length)
    throw new Error("inventoryで確認した旧パッケージ名を指定してください");
  const current = new Set(
    images.map(({ image }) => image.slice(registry.length)),
  );
  // 全対象の検証を先に終え、後半の入力ミスで前半だけ削除される事態を避ける。
  const selected = [...new Set(names)].map((name) => {
    const item = remote.find((entry) => entry.name === name);
    if (
      current.has(name) ||
      !item ||
      item.repository?.full_name !== repository
    ) {
      throw new Error(
        `現行・所属不明・別リポジトリのパッケージは削除できません: ${name}`,
      );
    }
    return item;
  });
  for (const item of selected) {
    console.log(`旧構成を削除: ${registry}${item.name}`);
    run("gh", [
      "api",
      "--method",
      "DELETE",
      `/orgs/Sincromisor/packages/container/${encodeURIComponent(item.name)}`,
    ]);
  }
}

/** 公開対象との照合結果を一覧にし、削除は専用の検証を通してから行う。 */
function managePackages(images) {
  const remote = packages();
  if (command === "delete-retired") return deleteRetired(images, remote);
  const inventory = remote.map(({ name, visibility, repository: repo }) => ({
    name,
    visibility,
    repository: repo?.full_name ?? null,
    current: images.some(({ image }) => image === registry + name),
  }));
  console.log(JSON.stringify(inventory, null, 2));
}

/** pushは履歴タグを必須とし、releaseだけが直前のビルド結果を自動選択する。 */
function validateArgs() {
  if (
    (!builds &&
      !sendsBuilt &&
      !["plan", "inventory", "delete-retired"].includes(command)) ||
    (keepLocal && rawArgs.includes("--prune-local")) ||
    ((keepLocal || rawArgs.includes("--prune-local")) && !publishes) ||
    (!sendsBuilt && command !== "delete-retired" && names.length) ||
    (command === "push" && !names.length) ||
    (sendsBuilt &&
      (names.length > 1 || (names.length && !historyTag.test(names[0]))))
  ) {
    throw new Error(
      "使い方: node scripts/publish-images.mjs plan|build|release|publish|push|inventory|delete-retired [--keep-local] [タグまたは旧パッケージ名...]",
    );
  }
}

/** タグを推測せず、現在のコミットと対応する記録だけを公開候補にする。 */
function builtTag(sha) {
  const tag = existsSync(tagFile) ? readFileSync(tagFile, "utf8").trim() : "";
  if (!historyTag.test(tag) || !tag.endsWith(`-${sha.slice(0, 12)}`))
    throw new Error(
      "現在のコミットのビルド記録がありません。先に npm run images:build を実行してください。",
    );
  return tag;
}

/** 指定操作を実行し、一時展開したソースを成功・失敗の双方で片付ける。 */
function main(storage) {
  // 再ビルドが途中で失敗したとき、前の成果物を誤って公開しないようにする。
  if (builds) rmSync(tagFile, { force: true });
  const sha = run("git", ["rev-parse", "HEAD"]).trim();
  const created = new Date().toISOString();
  const tag = sendsBuilt
    ? (names[0] ?? builtTag(sha))
    : `${created.replace(/[-:]/g, "").slice(0, 15).toLowerCase()}-${sha.slice(0, 12)}`;
  const temp = mkdtempSync(join(tmpdir(), "sincromisor-publish-"));
  const source = join(temp, "source");
  try {
    run("git", [
      "archive",
      "--format=tar",
      `--output=${join(temp, "source.tar")}`,
      sha,
    ]);
    mkdirSync(source);
    run("tar", ["-xf", join(temp, "source.tar"), "-C", source]);
    const images = targets(source, run);
    if (command === "plan")
      console.error(
        "設定ツール: sincromisor-config-linux-amd64, checksums.txt",
      );
    console.log(
      `ソース: ${sha}\n履歴タグ: ${tag}\n${images.map(({ name, image, tag }) => `${name}: ${image}:${tag}`).join("\n")}`,
    );
    if (command === "inventory" || command === "delete-retired")
      managePackages(images);
    if (builds) {
      if (storage.state.enabled) maintain(storage, true);
      try {
        buildConfig({ root, sha, tag }, source, run);
        buildImages(images, { sha, tag, created }, storage);
      } finally {
        recover(storage.root, storage.state.enabled);
      }
    }
    if (command === "build") {
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(tagFile, `${tag}\n`, { flag: "wx" });
      console.log(
        `ビルド完了: ${tag}\n公開するには npm run images:release を実行してください。`,
      );
    }
    if (publishes) publishImages(images, tag, storage);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  validateArgs();
  if (builds || publishes) withStorage(main);
  else main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
