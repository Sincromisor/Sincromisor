#!/usr/bin/env node
/**
 * 公開済み履歴、確認済みの旧版、終了した検証だけを回収する。
 * CLIの定期処理は明示的に有効にしたEngineだけで動く。自動回収ではstale全体を選ばない。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  auditImages,
  collectComposeReferences,
  collectContainerImageIds,
  collectLocalImages,
  normalizeImageRef,
} from "./docker-images-audit.mjs";
import {
  docker,
  GiB,
  guardedBuild,
  recover,
  withStorage,
} from "./docker-capacity.mjs";

const managed = /^ghcr\.io\/sincromisor\/[a-z0-9-]+:/;
const history = /:(\d{8}t\d{6}-[a-f0-9]{12})$/;
const grace = 7 * 86400000;

/** 保持中のタスクやラベルなしの旧命名は、自動削除の根拠にしない。 */
function finished(ref, labels) {
  const task = labels["dev.sincromisor.task"];
  if (
    !/^task-\d{12}-[a-z0-9-]+$/.test(task) ||
    labels["dev.sincromisor.ephemeral"] !== "true" ||
    !ref.startsWith("local.sincromisor.test/") ||
    !ref.endsWith(":" + task)
  )
    return false;
  for (const category of readdirSync("tasks", { withFileTypes: true })) {
    if (!category.isDirectory()) continue;
    const path = join("tasks", category.name, task, "meta.yaml");
    if (existsSync(path))
      return /^status: (done|cancelled|superseded)$/m.test(
        readFileSync(path, "utf8"),
      );
  }
  return false;
}

/** タグを再利用した別イメージや、確認前の復旧用IDを候補に含めない。 */
export function eligible(entry, state, now = Date.now()) {
  if (!entry.removable || entry.sharedWithActiveId) return false;
  const { ref, id } = entry;
  if (entry.category === "ephemeral") return finished(ref, entry.labels);
  if (entry.category !== "stale") return false;
  const old = state.replaced[id];
  if (old && !old.confirmed) return false;
  const tag = ref.match(history)?.[1];
  if (tag && managed.test(ref)) {
    const record = state.releases[tag];
    return Boolean(
      record?.ids[ref] === id &&
        (record.phase === "published" ||
          (record.phase === "superseded" && now - record.time >= grace)),
    );
  }
  return Boolean(
    old?.confirmed &&
      managed.test(old.ref) &&
      (entry.untagged || old.ref === ref) &&
      state.tags[old.nextRef] === old.next &&
      now - old.time >= grace,
  );
}

/** 再検査に失敗したら停止する。別名やコンテナのある実体には触れない。 */
export function collectExpired(storage, apply, onlyTag) {
  const { state, save } = storage;
  const entries = auditImages();
  const removed = new Set();
  for (const entry of entries) {
    if (onlyTag && !entry.ref.endsWith(":" + onlyTag)) continue;
    if (!eligible(entry, state)) continue;
    const { removeTarget, id, shortId } = entry;
    console.log(`回収候補 ${removeTarget} (${shortId})`);
    if (!apply) continue;
    const current = collectLocalImages().find((item) => item.id === id);
    if (
      !current ||
      current.containerCount ||
      collectContainerImageIds().has(id) ||
      (entry.untagged
        ? current.repoTags.length !== 0
        : current.repoTags.length !== 1 || current.repoTags[0] !== removeTarget)
    ) {
      console.warn(`参照変化または別名のため保持 ${shortId}`);
      continue;
    }
    if (docker("image", "inspect", "--format", "{{.Id}}", removeTarget) !== id)
      throw new Error("削除直前に対象IDが変わりました");
    docker("image", "rm", removeTarget);
    removed.add(id);
    console.log(`削除 ${removeTarget}`);
  }
  if (!apply) return;
  const present = new Set(
    removed.size
      ? collectLocalImages().map((i) => i.id)
      : entries.map((e) => e.id),
  );
  for (const id of removed) {
    if (present.has(id)) throw new Error(`削除後もIDが残っています ${id}`);
  }
  for (const [tag, record] of Object.entries(state.releases)) {
    if (
      ["published", "superseded"].includes(record.phase) &&
      !Object.values(record.ids).some((id) => present.has(id))
    )
      delete state.releases[tag];
    else if (record.phase !== "published")
      console.log(`履歴を保持 ${tag} (${record.phase})`);
  }
  for (const id of Object.keys(state.replaced)) {
    if (!present.has(id)) delete state.replaced[id];
    else if (!state.replaced[id].confirmed) console.log(`更新確認待ち ${id}`);
  }
  save();
}

/** 生のCompose操作や異常終了でも次回に差分を検出する。復旧の終了は利用者が確認する。 */
function snapshot(storage) {
  const { state, save } = storage;
  const current = {};
  const refs = collectComposeReferences(process.cwd());
  for (const image of collectLocalImages()) {
    for (const ref of image.repoTags) {
      if (managed.test(ref) && refs.has(ref) && !history.test(ref))
        current[ref] = image.id;
    }
  }
  const pending = {};
  for (const [ref, id] of Object.entries({ ...state.pending, ...state.tags })) {
    // 固定版のタグ更新も追跡する。同じリポジトリに複数の後継候補があれば判断を保留する。
    const candidates = Object.keys(current).filter(
      (key) => key.split(":")[0] === ref.split(":")[0],
    );
    const nextRef = current[ref]
      ? ref
      : candidates.length === 1
        ? candidates[0]
        : null;
    // 新しい固定タグの取得前に設定だけ更新された期間も、旧IDを失わない。
    if (!nextRef && candidates.length === 0) pending[ref] = id;
    if (nextRef && current[nextRef] !== id) {
      state.replaced[id] = {
        ref,
        nextRef,
        next: current[nextRef],
        time: Date.now(),
        confirmed: false,
      };
    }
  }
  state.pending = pending;
  state.tags = current;
  save();
}

/** 生のBuildx操作が進行中なら次回に回し、履歴の取得失敗も空とみなさない。 */
export function maintain(storage, apply) {
  if (apply && !storage.state.enabled) throw new Error("自動回収は未許可です");
  if (
    docker(
      "buildx",
      "history",
      "ls",
      "--builder",
      "default",
      "--filter",
      "status=running",
      "--format",
      "{{.Status}}",
    )
  )
    throw new Error("ビルド中のため回収を延期しました");
  if (apply) snapshot(storage);
  collectExpired(storage, apply);
  return recover(storage.root, apply);
}

/** ビルド対象を一件ずつ検査する。失敗時にも新旧IDと空き容量を記録する。 */
function compose(storage, operation, names) {
  const { services } = JSON.parse(
    docker("compose", "config", "--format", "json"),
  );
  // 配布イメージに戻す場合だけ、対象を省略して起動構成全体を取得できる。
  const targets =
    operation === "pull" && !names.length
      ? Object.keys(services).filter((key) => services[key].image)
      : names;
  if (
    !targets.length ||
    targets.some(
      (key) =>
        !/^[a-z0-9][a-z0-9-]*$/.test(key) ||
        !Object.hasOwn(services, key) ||
        !services[key][operation === "build" ? "build" : "image"],
    )
  )
    throw new Error("Composeの対象を確認してください");
  if (storage.state.enabled) maintain(storage, true);
  else snapshot(storage);
  try {
    for (const name of targets) {
      const image = normalizeImageRef(services[name].image);
      const large =
        targets.length > 1 ||
        /recognizer|translator|synthesizer|voicevox|cuda|llama/.test(
          image + name,
        );
      guardedBuild(storage, operation + ":" + name, large, () => {
        const args =
          operation === "build"
            ? ["build", "--builder", "default"]
            : ["pull", "--policy", "always"];
        execFileSync("docker", ["compose", ...args, name], {
          stdio: "inherit",
        });
      });
    }
  } finally {
    snapshot(storage);
    recover(storage.root, storage.state.enabled);
  }
}

/** enableとdisableで接続先別の自動回収の許可を明示する。 */
function main([command = "maintain", ...args]) {
  // 全件ビルドはコミットから履歴タグを作る。起動用タグの更新へ暗黙に切り替えない。
  if (command === "build" && !args.length)
    throw new Error(
      "全件ビルドは npm run re:build-container を実行してください。個別ビルドは npm run images:storage -- build <サービス名...> で対象を指定してください。",
    );
  withStorage((storage) => {
    const { state, save } = storage;
    if (command === "build" || command === "pull")
      return compose(storage, command, args);
    if (command === "confirm" && args.length === 1) {
      snapshot(storage);
      const old = state.replaced[args[0]];
      if (!old || old.next !== state.tags[old.nextRef])
        throw new Error("更新元または更新先のIDが一致しません");
      old.confirmed = true;
      save();
      return;
    }
    if (["enable", "disable"].includes(command) && !args.length) {
      state.enabled = command === "enable";
      if (state.enabled) snapshot(storage);
      save();
      return;
    }
    if (
      command !== "maintain" ||
      (args.length && (args.length !== 1 || args[0] !== "--apply"))
    )
      throw new Error(
        "images:storage maintain [--apply] | build <サービス名...> | pull [サービス名...] | confirm 旧ID | enable|disable",
      );
    const stats = maintain(storage, args.length === 1);
    if (args.length && stats.free < 80 * GiB) process.exitCode = 1;
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
