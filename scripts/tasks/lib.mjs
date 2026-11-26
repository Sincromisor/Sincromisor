/**
 * タスク管理の共有ユーティリティ（Node / Bun どちらでも動作する純 ESM）。
 *
 * 依存は `yaml` パッケージのみ（`bun add yaml` または `npm i yaml`）。
 * Bun 専用 API は使わず、node:fs / node:path のみで実装している。
 *
 * meta の独自フィールド保全（保全制）:
 *   readMeta は既知 12 フィールド以外のトップレベルキーを `extra` として値・型を保ったまま
 *   収集し、stringifyMeta が出現順で末尾に出力する。これにより set/close が meta を書き戻して
 *   も導入先リポジトリの独自フィールド（過去タスク ID・外部管理 ID 等）が無言で消えない。
 *
 * レイアウト（正本）:
 *   <TASKS_ROOT>/<category>/<task-dir>/task.md    # 承認済み仕様（不変）
 *   <TASKS_ROOT>/<category>/<task-dir>/meta.yaml   # 可変ライフサイクル（status の正本）
 *   <TASKS_ROOT>/<category>/<task-dir>/review.md   # task-reviewer 出力
 *   <TASKS_ROOT>/<category>/<task-dir>/impl.md      # task-implementer 作業ログ
 *   <TASKS_ROOT>/<category>/<task-dir>/eval.md      # impl-evaluator 出力
 *   <TASKS_ROOT>/<category>/index.md                # genIndex.mjs が AUTOGEN ブロックを再生成
 */

import { existsSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";

/** タスク群を格納するルートディレクトリ（リポジトリ相対）。プロジェクトに合わせて変更可。 */
export const TASKS_ROOT = process.env.TASKS_ROOT ?? "tasks";

export const STATUSES = ["open", "blocked", "done", "cancelled", "superseded"];

/** 終端ステータス（到達すると `closed_at` を持つ）。`open`/`blocked` は非終端。 */
export const TERMINAL_STATUSES = ["done", "cancelled", "superseded"];

/** タスク名に日本語の文字が少なくとも1文字含まれるか判定する。 */
export function hasJapaneseText(value) {
    return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(value);
}

// 一覧表示の並び順: 対応が必要なもの（open→blocked）を先頭、終端をその後ろ。
const STATUS_RANK = { open: 0, blocked: 1, done: 2, cancelled: 3, superseded: 4 };

/**
 * @typedef {Object} TaskMeta
 * @property {string} id           ディレクトリ名（`task-` 接頭辞込み）と一致する安定 ID
 * @property {string} title
 * @property {string} category
 * @property {"open"|"blocked"|"done"|"cancelled"|"superseded"} status
 * @property {string|null} [blocked_reason]  `status=blocked` 時の停止理由・解除条件（非 blocked 時は null / 出力省略）
 * @property {string[]} depends_on  依存タスクの id 配列
 * @property {string|null} superseded_by
 * @property {string|null} review   APPROVED | NEEDS_REVISION | null
 * @property {string|null} reviewed_sha  過去の独立レビュー記録と外部ツール向け互換フィールド
 * @property {string|null} verdict  PASS | FAIL | null
 * @property {number} attempts      再実装ループ回数
 * @property {string|null} created_at
 * @property {string|null} closed_at
 * @property {Record<string, unknown>} [extra]  既知フィールド以外のトップレベルキー（保全用）
 */

/** 既知のトップレベルキー（この順序が stringifyMeta の決定的出力順になる）。 */
export const KNOWN_META_KEYS = [
    "id",
    "title",
    "category",
    "status",
    "blocked_reason",
    "depends_on",
    "superseded_by",
    "review",
    "reviewed_sha",
    "verdict",
    "attempts",
    "created_at",
    "closed_at",
];

/**
 * 生の YAML オブジェクトから既知キーを除いた残差を出現順で extra として抽出する。
 * @param {Record<string, unknown>} raw
 * @returns {Record<string, unknown>}
 */
function collectExtra(raw) {
    const known = new Set(KNOWN_META_KEYS);
    /** @type {Record<string, unknown>} */
    const extra = {};
    for (const key of Object.keys(raw)) {
        if (!known.has(key)) extra[key] = raw[key];
    }
    return extra;
}

/**
 * @typedef {Object} DiscoveredTask
 * @property {TaskMeta} meta
 * @property {string} metaPath   meta.yaml のパス
 * @property {string} dir         タスクディレクトリ
 * @property {string} taskMdPath  task.md のパス
 */

/** @returns {value is "open"|"blocked"|"done"|"cancelled"|"superseded"} */
export function isStatus(value) {
    return typeof value === "string" && STATUSES.includes(value);
}

/** meta.yaml を読み、欠落フィールドは安全なデフォルトで補完する。 */
export async function readMeta(metaPath) {
    const raw = yamlParse(await readFile(metaPath, "utf8")) ?? {};
    const dir = dirname(metaPath);
    const id = typeof raw.id === "string" ? raw.id : basename(dir);
    const status = isStatus(raw.status) ? raw.status : "open";
    const extra = collectExtra(raw);
    return {
        id,
        title: typeof raw.title === "string" ? raw.title : id,
        category: typeof raw.category === "string" ? raw.category : basename(dirname(dir)),
        status,
        blocked_reason:
            typeof raw.blocked_reason === "string" && raw.blocked_reason.trim() !== ""
                ? raw.blocked_reason
                : null,
        depends_on: Array.isArray(raw.depends_on) ? raw.depends_on.map(String) : [],
        superseded_by: typeof raw.superseded_by === "string" ? raw.superseded_by : null,
        review: typeof raw.review === "string" ? raw.review : null,
        reviewed_sha: typeof raw.reviewed_sha === "string" ? raw.reviewed_sha : null,
        verdict: typeof raw.verdict === "string" ? raw.verdict : null,
        attempts: typeof raw.attempts === "number" ? raw.attempts : 0,
        created_at: typeof raw.created_at === "string" ? raw.created_at : null,
        closed_at: typeof raw.closed_at === "string" ? raw.closed_at : null,
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
    };
}

/**
 * TaskMeta を決定的なキー順・ブロック形式の YAML 文字列にする。
 * 既知 12 フィールドを固定順で出力した後、`extra` の各キーを入力時の出現順で末尾に出力する。
 * `extra` が空（既知フィールドのみ）の場合の出力は現行と完全一致する（既存 task への回帰なし）。
 */
export function stringifyMeta(meta) {
    // 明示的な順序でオブジェクトを組む（yaml.stringify は挿入順を保つ）
    const ordered = {
        id: meta.id,
        title: meta.title,
        category: meta.category,
        status: meta.status,
        ...(meta.blocked_reason ? { blocked_reason: meta.blocked_reason } : {}),
        depends_on: meta.depends_on,
        superseded_by: meta.superseded_by,
        review: meta.review,
        reviewed_sha: meta.reviewed_sha,
        verdict: meta.verdict,
        attempts: meta.attempts,
        created_at: meta.created_at,
        closed_at: meta.closed_at,
    };
    // 既知キーの後に独自フィールド（extra）を出現順で追加する
    if (meta.extra) {
        for (const key of Object.keys(meta.extra)) {
            if (!(key in ordered)) ordered[key] = meta.extra[key];
        }
    }
    return yamlStringify(ordered);
}

/**
 * `package.json` の `taskMeta.customFields`（`string[]`）を読む。
 * setMeta が `key=value` で設定を許可する宣言済みカスタムフィールド名の集合。
 * 既存の gateSteps / evalWorktree と同じく package.json を設定の正本とする。
 * 未定義・不正な場合は空配列を返す（タイポ保護のため既定で何も許可しない）。
 * @param {string} [pkgPath]
 * @returns {Promise<string[]>}
 */
export async function readCustomFields(pkgPath = "package.json") {
    try {
        const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
        const fields = pkg?.taskMeta?.customFields;
        if (!Array.isArray(fields)) return [];
        return fields.filter((f) => typeof f === "string");
    } catch {
        return [];
    }
}

/**
 * close コミットで `git add` する対象パス集合を返す（純関数）。
 *
 * **自タスクディレクトリのみ**を返す（`task.md` / `meta.yaml` / `review.md` / `impl.md` /
 * `eval.md` / `acceptance/` を一括で含む）。グローバル index 再生成（`tasks:reindex`）は
 * close から完全分離したため、カテゴリ `index.md` は**意図的に含めない**。これにより
 * per-task close は互いに素なパスのみを触り、並列・worktree マージで衝突しない。
 *
 * 末尾スラッシュは正規化する（`git diff --cached --name-only` の判定と一致させるため）。
 * @param {string} taskDir
 * @returns {string[]}
 */
export function buildCloseCommitPaths(taskDir) {
    return [taskDir.replace(/\/+$/, "")];
}

/** close commit に含めてはならない非公開・raw artifact の拡張子。 */
const PRIVATE_ARTIFACT_EXTENSIONS = new Set([
    ".avi",
    ".m4v",
    ".mkv",
    ".mov",
    ".mp4",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".webm",
    ".ndjson",
    ".jsonl",
]);

/** 公開タスク成果物としてレビューなしに扱える最大サイズ（5 MiB）。 */
export const MAX_PUBLIC_TASK_ARTIFACT_BYTES = 5 * 1024 * 1024;

/**
 * `tasks:check` および `tasks:close` で、公開リポジトリへ入れてはならない検証原本を判定する。
 *
 * 動画、検証screenshot、frame 単位の raw replay は、集計値や再現手順とは異なり、容量・privacy・再配布条件を
 * 個別に管理する必要がある。これらは `work/private-artifacts/<task-id>/` に保存し、task 側には
 * SHA-256、集計結果、取得手順だけを残す。拡張子を偽装した巨大成果物も取り込まないよう、
 * 公開artifactにはサイズ上限も適用する。
 *
 * @param {string} path リポジトリ相対またはタスク配下のパス
 * @param {number} sizeBytes ファイルサイズ
 * @returns {string|null} 拒否理由。公開可能なら null
 */
export function getPrivateTaskArtifactReason(path, sizeBytes) {
    const normalized = path.replaceAll("\\", "/").toLowerCase();
    if (!normalized.includes("/artifacts/")) return null;
    if (normalized.includes("/artifacts/private/")) return "private artifact directory";

    const compressedBase = normalized.replace(/\.(gz|bz2|xz|zst)$/, "");
    const extension = compressedBase.slice(compressedBase.lastIndexOf("."));
    if (PRIVATE_ARTIFACT_EXTENSIONS.has(extension)) {
        return `private/raw artifact extension: ${extension}`;
    }
    if (sizeBytes > MAX_PUBLIC_TASK_ARTIFACT_BYTES) {
        return `public artifact exceeds ${MAX_PUBLIC_TASK_ARTIFACT_BYTES} bytes`;
    }
    return null;
}

/**
 * タスクディレクトリ配下を再帰走査し、公開リポジトリへ含めてはならない検証原本や上限超過成果物を列挙する。
 *
 * 通常変更で実行する `tasks:check` と、専用ワークツリー経路で実行する `tasks:close` の双方が本関数を共有し、
 * 作業経路の違いによる非公開成果物の混入漏れを防ぐ。
 *
 * @param {string} dir 走査対象のタスクディレクトリ
 * @returns {Promise<string[]>} `<path> (<reason>)` 形式の違反一覧（違反なしなら空配列）
 */
export async function findPrivateArtifacts(dir) {
    const violations = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            violations.push(...(await findPrivateArtifacts(path)));
        } else if (entry.isFile()) {
            const { size } = await stat(path);
            const reason = getPrivateTaskArtifactReason(path, size);
            if (reason) violations.push(`${path} (${reason})`);
        }
    }
    return violations;
}

/**
 * @typedef {Object} CloseCommitFacts
 * @property {string} id            タスク ID（`Refs:` と既定 `{id}` 展開に使う）
 * @property {"PASS"|"FAIL"} verdict
 * @property {number} attempts      再実装ループ回数
 * @property {string} taskDir       タスクディレクトリ（成果物ポインタの基点）
 * @property {string[]} [artifactFiles] 実在する成果物ファイル名（省略時はディスクから自動判定し既定 `task.md`）
 */

const CLOSE_ARTIFACT_CANDIDATES = ["task.md", "eval.md", "impl.md"];

/**
 * タスクディレクトリ内で参照可能な成果物パス列を日本語散文向けに整形する。
 *
 * `eval.md` と `impl.md` は任意成果物のため、実際に存在する場合のみ併記し、
 * 存在しないファイルへの壊れた参照を完了コミット本文へ残さない。
 *
 * @param {string} taskDir
 * @param {string[]} [explicitFiles]
 * @returns {string}
 */
function formatCloseArtifactRefs(taskDir, explicitFiles) {
    const files =
        explicitFiles ??
        CLOSE_ARTIFACT_CANDIDATES.filter((name) => existsSync(join(taskDir, name)));
    const names = files.length > 0 ? files : ["task.md"];
    const formatted = names.map((name) => `\`${taskDir}/${name}\``);
    if (formatted.length === 1) return formatted[0];
    if (formatted.length === 2) return `${formatted[0]}と${formatted[1]}`;
    return formatted.join("、");
}

/**
 * `package.json` の `taskClose.commitTemplate`（プレースホルダー付き文字列）を読む。
 * gateSteps / taskMeta.customFields と同じく cwd の package.json を設定の正本とする
 * （依存追加なし・JSON.parse のみで読む）。ファイル不在 / 未設定 / 解析失敗の
 * いずれも `null` を返し、呼び出し側は既定本文へ戻す（完了処理を止めない）。
 * @param {string} [pkgPath]
 * @returns {Promise<string|null>}
 */
export async function readCommitTemplate(pkgPath = "package.json") {
    try {
        const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
        const tpl = pkg?.taskClose?.commitTemplate;
        return typeof tpl === "string" ? tpl : null;
    } catch {
        return null;
    }
}

/**
 * 完了処理コミットの本文を返す。
 *
 * 自動生成する本文も手書きと同じ規約に従い、判定、試行回数、確認、残る判断事項を
 * 一段落の日本語散文にまとめる。`Refs:`だけは履歴検索用のフッターとして分離する。
 *
 * `template` を渡すと既定本文の代わりにプレースホルダーを展開した文字列を返す。
 * 利用可能なプレースホルダー: `{id}` / `{verdict}` / `{attempts}` / `{taskDir}` / `{artifacts}`。
 * 未知のプレースホルダー（例: `{unknown}`）はそのまま温存する（壊さない）。
 * @param {CloseCommitFacts} facts
 * @param {string|null} [template]
 * @returns {string}
 */
export function buildCloseCommitBody(facts, template) {
    const taskDir = facts.taskDir.replace(/\/+$/, "");
    const artifacts = formatCloseArtifactRefs(taskDir, facts.artifactFiles);
    if (template != null) {
        return template
            .replaceAll("{id}", facts.id)
            .replaceAll("{verdict}", facts.verdict)
            .replaceAll("{attempts}", String(facts.attempts))
            .replaceAll("{taskDir}", taskDir)
            .replaceAll("{artifacts}", artifacts);
    }
    return (
        `タスクの最終判定を${facts.verdict}（試行${facts.attempts}回）として記録し、成果物を同期した。` +
        `\`npm run tasks:check\`で確認し、詳細は${artifacts}を参照する。` +
        `\n\nRefs: ${facts.id}`
    );
}

/** 全カテゴリ配下の `task-*` ディレクトリを走査して DiscoveredTask[] を返す。 */
export async function discoverTasks(root = TASKS_ROOT) {
    /** @type {DiscoveredTask[]} */
    const out = [];
    for (const category of await listDirs(root)) {
        const catDir = join(root, category);
        for (const name of await listDirs(catDir)) {
            if (!name.startsWith("task-")) continue;
            const dir = join(catDir, name);
            const metaPath = join(dir, "meta.yaml");
            if (!existsSync(metaPath)) continue;
            const meta = await readMeta(metaPath);
            out.push({ meta, metaPath, dir, taskMdPath: join(dir, "task.md") });
        }
    }
    out.sort((a, b) => a.meta.id.localeCompare(b.meta.id));
    return out;
}

/** あるディレクトリ直下のサブディレクトリ名一覧（存在しなければ空配列）。 */
export async function listDirs(dir) {
    try {
        const entries = await readdir(dir, { withFileTypes: true });
        return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
        return [];
    }
}

export function sortByStatusThenId(a, b) {
    const r = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    return r !== 0 ? r : a.id.localeCompare(b.id);
}

/** マークダウンのテーブルセルで安全に使えるようパイプ等をエスケープ。 */
export function mdCell(s) {
    return s.replace(/\|/g, "\\|").replace(/\n+/g, " ").trim();
}

/** `from` ファイルから `to` ファイルへの POSIX 相対リンク（`./` 始まりを保証）。 */
export function relLink(fromFile, toFile) {
    let rel = relative(dirname(fromFile), toFile).split("\\").join("/");
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return rel;
}

/** ディレクトリを作成してからテキストを書き込む（mkdir -p 相当）。 */
export async function writeFileEnsured(filePath, content) {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
}

/** YYYY-MM-DD（ローカル日付。newTask の timestamp と同じくローカル時刻基準）。 */
export function today() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
