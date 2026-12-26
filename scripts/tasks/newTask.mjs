#!/usr/bin/env node
/**
 * 新規タスクの雛形（task.md + meta.yaml）を生成する。
 *
 *   node scripts/tasks/newTask.mjs <category> "<タイトル>" [--slug=<slug>] [--depends=a,b] [--allow-new-category]
 *
 * 例:
 *   node scripts/tasks/newTask.mjs task-management "タスク規則を更新" --slug=update-task-rules
 *
 * - id = task-<yyMMddHHmmss>-<slug>
 * - slug は --slug 未指定ならタイトルから生成（英数とハイフンのみ）。
 *   日本語タイトルなど英数字を含まない場合は --slug=<英数とハイフン> が必須。
 * - 既存の `tasks/<category>` に存在しないカテゴリを指定した場合は、表記ゆれによる重複カテゴリ増殖を防ぐため
 *   エラー終了する。意図的に新設するときだけ `--allow-new-category` を付ける。
 * - 凍結カテゴリは既存参照のために維持し、新規起票では標準カテゴリを案内する。
 * - status=open / created_at=当日 で meta.yaml を作成する。
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
    hasJapaneseText,
    listDirs,
    stringifyMeta,
    TASKS_ROOT,
    today,
    writeFileEnsured,
} from "./lib.mjs";

const CATEGORY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// 新規起票の標準カテゴリ。分類は tasks/README.md と同期する。
const STANDARD_CATEGORIES = [
    "backend",
    "frontend",
    "sincro-rtc",
    "infrastructure",
    "documentation",
    "task-management",
    "performance",
    "bug",
    "dependency-security",
];

// 旧カテゴリの参照を維持しつつ、新規起票を標準カテゴリに集約する。
const FROZEN_CATEGORIES = new Map(
    Object.entries({
        "character-sincro-motion": "frontend",
        "design-documents": "documentation",
        docs: "documentation",
        "failure-diagnostics": "bug",
        "frontend-coding-standards": "frontend",
        "frontend-directory-restructure": "frontend",
        "frontend-maintenance": "frontend",
        "frontend-tooling": "frontend",
        "frontend-ui-guidance": "frontend",
        "media-device-selection": "frontend",
        "multimodal-asr": "backend",
        "proper-noun-biasing": "backend",
        "python-tooling": "backend",
        "realtime-translate": "backend",
        rtc: "sincro-rtc",
        "rtc-maintenance": "sincro-rtc",
        server: "backend",
    }),
);

function fail(msg) {
    console.error(`エラー: ${msg}`);
    process.exit(1);
}

function timestamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return (
        String(d.getFullYear()).slice(2) +
        p(d.getMonth() + 1) +
        p(d.getDate()) +
        p(d.getHours()) +
        p(d.getMinutes()) +
        p(d.getSeconds())
    );
}

function slugify(s) {
    return s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
}

async function main() {
    const args = process.argv.slice(2);
    const flags = new Map();
    let allowNewCategory = false;
    const positional = [];
    for (const a of args) {
        if (a === "--") continue;
        if (a === "--allow-new-category") {
            allowNewCategory = true;
            continue;
        }
        const m = a.match(/^--([^=]+)=(.*)$/);
        if (m) flags.set(m[1], m[2]);
        else if (a.startsWith("--")) fail(`未知のオプションです: ${a}`);
        else positional.push(a);
    }
    const [category, title] = positional;
    if (!category || !title) {
        fail(
            '使い方: node scripts/tasks/newTask.mjs <category> "<タイトル>" [--slug=..] [--depends=a,b] [--allow-new-category]',
        );
    }
    if (!CATEGORY_PATTERN.test(category)) {
        fail(`category は英小文字・数字・ハイフン（kebab-case）で指定してください: ${category}`);
    }
    if (!hasJapaneseText(title)) {
        fail("タイトルは、固有名詞だけでなく内容を説明する日本語を含めてください。");
    }

    // 明示的なカテゴリ新設オプションでも、凍結済みカテゴリへの起票は拒否する。
    const recommended = FROZEN_CATEGORIES.get(category);
    if (recommended) {
        fail(`カテゴリ "${category}" は新規起票を凍結しています。推奨カテゴリ: ${recommended}`);
    }

    const categoryDir = join(TASKS_ROOT, category);
    if (!existsSync(categoryDir) && !allowNewCategory) {
        const existingCategories = (await listDirs(TASKS_ROOT))
            .filter((name) => !FROZEN_CATEGORIES.has(name))
            .sort();
        const hint =
            existingCategories.length > 0
                ? `\n既存のカテゴリ (${existingCategories.length} 件): ${existingCategories.join(", ")}`
                : "\n既存のカテゴリはまだありません。";
        fail(
            `カテゴリ "${category}" は ${TASKS_ROOT}/ 配下に存在しません。既存カテゴリを使うか、意図的な新設時は --allow-new-category を指定してください。${hint}\n標準カテゴリ: ${STANDARD_CATEGORIES.join(", ")}`,
        );
    }

    const slug = flags.get("slug") ? slugify(flags.get("slug")) : slugify(title);
    if (!slug) fail("slug を生成できません。--slug=<英数とハイフン> を指定してください。");

    const id = `task-${timestamp()}-${slug}`;
    const dir = join(categoryDir, id);
    if (existsSync(join(dir, "meta.yaml"))) fail(`既に存在します: ${dir}`);

    const depends = (flags.get("depends") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

    /** @type {import("./lib.mjs").TaskMeta} */
    const meta = {
        id,
        title,
        category,
        status: "open",
        depends_on: depends,
        superseded_by: null,
        review: null,
        reviewed_sha: null,
        verdict: null,
        attempts: 0,
        created_at: today(),
        closed_at: null,
        extra: {
            legacy_ids: [],
        },
    };

    const taskMd = `# ${title}

<!-- ${TASKS_ROOT}/AUTHORING-CHECKLIST.md と documents/rules/coding-md.md に従い、変更のリスクに必要な項目だけを日本語で具体化する。 -->
<!-- ${TASKS_ROOT}/publication-boundary.md に従い、タイトル・本文・成果物へ閲覧制限付き情報や開発用デプロイ環境の記録を転記しない。 -->

## 背景 / 目的

<!-- 解決する問題。ユーザー要求、既存契約、再現済み不具合、安全性、実行上の制約のどれが根拠か。 -->

## 完了条件（受け入れ条件）

<!-- 利用者が求める最小の結果と、その確認方法。根拠のない性能値、網羅試験、複数環境対応を追加しない。 -->

- [ ] <検証可能な条件1>
- [ ] <検証可能な条件2>

## 設計判断

<!-- 実装結果を左右する判断だけを書く。外部境界がある場合は、設定値・ポート・アドレス・死活確認の
  供給元、消費先、正本もここか実装方針に明記する。通常の実装判断や不採用案の網羅は不要。 -->

## スコープ境界

<!-- 本タスクの作業と、今回は行わないこと。 -->

## 実装方針

<!-- 変更する主なファイル、再利用する既存パターン、高リスク時だけ必要な不変条件・観測点。 -->

## テスト

<!-- 変更範囲に対応する最小の確認。全体3点検査は高リスクまたは横断変更だけ。
  高リスク統合タスクだけは必要に応じて
  単体テスト、所有者間の結合テスト、本番用接続処理または契約用固定データの観測点を分ける。 -->

## ドキュメント同期の要否

<!-- 公開API / 通信契約 / 公開挙動への影響を判定。
  要なら同期先（APIスキーマ / 利用例 / README / 設計資料など）を具体名で受け入れ条件に書く。
  不要ならその理由を 1 行。公開エクスポート / 生成物を変えるなら再生成とコミットを方針に含める。 -->

`;

    await writeFileEnsured(join(dir, "meta.yaml"), stringifyMeta(meta));
    await writeFileEnsured(join(dir, "task.md"), taskMd);
    // レビュー記録や補助ディレクトリは、担当者が実際の成果物を保存するときに作る。
    console.log(`作成: ${dir}/`);
    console.log("  - task.md");
    console.log(`  - meta.yaml (status=open, created_at=${meta.created_at})`);
    console.log("\n次: task.md を記述 → tasks:index で index.md を再生成。");
}

await main();
