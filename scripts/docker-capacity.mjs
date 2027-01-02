/**
 * ローカルのDocker Engineごとにビルド、公開、日次回収を直列化する。
 * 許可と履歴は作業ツリー外に置き、プロセス終了時にはカーネルがロックを解放する。
 */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** サイズ文字列（例: "7.862GB", "425.9MB", "4.096kB"）をバイト数へ変換する。 */
export function parseSizeBytes(sizeText) {
  if (!sizeText || typeof sizeText !== "string") return 0;
  const match = sizeText
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i);
  if (!match) return 0;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factors = {
    b: 1,
    kb: 1e3,
    mb: 1e6,
    gb: 1e9,
    tb: 1e12,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
  };
  return Math.round(value * (factors[unit] ?? 1));
}

export const GiB = 1024 ** 3;
const reserve = 15 * GiB;
const target = 80 * GiB;
export const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** 共有層はイメージ側にも残る。回収可能な専有分から実際の空き不足を差し引く。 */
export function cacheBudget({ shared, privateBytes, free }) {
  return Math.max(
    reserve,
    Math.min(50 * GiB - shared, privateBytes + free - target),
  );
}

/** 全件・GPUなどの大型処理には通常より広い余裕を取り、前回増分を加味する。 */
export function requiredSpace(large, growth = 0) {
  return Math.max((large ? 50 : 20) * GiB, 20 * GiB + growth);
}

/** Dockerの保存先で一般利用者が実際に書き込める容量を使う。 */
function available(path) {
  const bytes = execFileSync("df", ["-B1", "--output=avail", "--", path], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .at(-1)
    .trim();
  if (!/^\d+$/.test(bytes)) throw new Error("保存先の空き容量を確認できません");
  return Number(bytes);
}

/** Buildxの表示サイズは概数。空のビルダーでも空き容量の検査は省略しない。 */
function measure(root) {
  const records = docker(
    "buildx",
    "du",
    "--builder",
    "default",
    "--format=json",
  );
  const result = { privateBytes: 0, shared: 0, free: available(root) };
  for (const line of records.split("\n").filter(Boolean)) {
    const row = JSON.parse(line);
    if (typeof row.Shared !== "boolean")
      throw new Error("キャッシュ共有状態が不明です");
    result[row.Shared ? "shared" : "privateBytes"] += parseSizeBytes(row.Size);
  }
  console.log(
    `空き ${(result.free / GiB).toFixed(1)} GiB、キャッシュ専有 ${(result.privateBytes / GiB).toFixed(1)} GiB、共有 ${(result.shared / GiB).toFixed(1)} GiB`,
  );
  return result;
}

/** 共用ビルダー全体に影響するため、対象を固定し、許可した接続先だけで回収する。 */
export function recover(root, apply) {
  let stats = measure(root);
  const filters = [["type=exec.cachemount", "until=48h"], ["until=168h"], []];
  for (const conditions of filters) {
    const budget = Math.floor(cacheBudget(stats));
    if (stats.privateBytes <= budget) break;
    const args = [
      "buildx",
      "prune",
      "--builder",
      "default",
      ...conditions.flatMap((filter) => ["--filter", filter]),
      "--reserved-space=15GiB",
      `--max-used-space=${budget}`,
      "--min-free-space=80GiB",
    ];
    console.log(`${apply ? "回収" : "計画"} docker ${args.join(" ")}`);
    if (apply) {
      docker(...args, "--force");
      stats = measure(root);
    }
  }
  if (stats.free < target)
    console.warn(
      "空き目標80 GiB未満。使用中のイメージや他の保存領域を確認してください。",
    );
  return stats;
}

/** リモートや別のビルダーにローカルの許可や空き容量を適用しない。 */
export function withStorage(action) {
  const endpoint = docker(
    "context",
    "inspect",
    "default",
    "--format",
    "{{.Endpoints.docker.Host}}",
  );
  if (
    docker("context", "show") !== "default" ||
    !endpoint.startsWith("unix://") ||
    (process.env.DOCKER_HOST && process.env.DOCKER_HOST !== endpoint) ||
    (process.env.BUILDX_BUILDER && process.env.BUILDX_BUILDER !== "default") ||
    !/^Driver:\s+docker\s*$/m.test(docker("buildx", "inspect", "default"))
  ) {
    throw new Error(
      "容量管理にはローカルのdefaultコンテキストとdockerドライバーが必要です",
    );
  }
  const id = docker("info", "--format", "{{.ID}}");
  if (!/^[A-Za-z0-9:-]+$/.test(id))
    throw new Error("Docker EngineのIDが不明です");
  const root = docker("info", "--format", "{{.DockerRootDir}}");
  const dir = join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
    "sincromisor",
    id,
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "storage.json");
  const fd = openSync(join(dir, "storage.lock"), "a", 0o600);
  try {
    // 親で開いたファイル記述を共有し、子のflock終了後も親が閉じるまで保持する。
    try {
      execFileSync("flock", ["-n", "3"], {
        stdio: ["ignore", "ignore", "pipe", fd],
      });
    } catch (cause) {
      throw new Error(
        "Dockerの容量管理ロックを取得できません。並行作業を確認してください",
        { cause },
      );
    }
    const state = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { enabled: false, growth: {}, releases: {}, replaced: {} };
    const save = () => {
      writeFileSync(file + ".tmp", JSON.stringify(state, null, 2), {
        mode: 0o600,
      });
      renameSync(file + ".tmp", file);
    };
    const free = () => available(root);
    return action({ state, save, free, root, id });
  } finally {
    closeSync(fd);
  }
}

/** 各サービスの実行直前に再判定する。失敗時も次回の見積もりに増加量を残す。 */
export function guardedBuild(storage, name, large, build) {
  const { state, free, save, root } = storage;
  const required = requiredSpace(large, state.growth[name]);
  let before = free();
  if (before < required && state.enabled) before = recover(root, true).free;
  if (before < required)
    throw new Error(
      `${name} の容量不足。必要な空き ${Math.ceil(required / GiB)} GiB`,
    );
  try {
    build();
  } finally {
    const after = free();
    state.growth[name] = Math.max(0, before - after);
    save();
    console.log(`${name} 完了時の空き ${(after / GiB).toFixed(1)} GiB`);
  }
}
