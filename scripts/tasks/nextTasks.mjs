#!/usr/bin/env node
/**
 * 「次に実行できる / 実行が推奨されるタスク」を `meta.yaml` 群から機械抽出する読み取り専用ツール。
 * `tasks:index`（status 別の単純一覧）に対し、本ツールは `depends_on` を辿って
 * **依存が解決済みで今すぐ着手できるか**まで判定し、推奨順に並べる。`/run-task` の前段に置く想定。
 * Node / Bun 両対応・依存は yaml のみ。
 *
 *   node scripts/tasks/nextTasks.mjs                          # READY / WAITING / BLOCKED を表示し、先頭に推奨1件
 *   node scripts/tasks/nextTasks.mjs --category=task-management # 指定カテゴリに絞って抽出（カンマ区切り可）
 *   node scripts/tasks/nextTasks.mjs --ready-only             # 即実行可（READY）のみ表示
 *   node scripts/tasks/nextTasks.mjs --json                   # 機械可読（エージェント連携・/run-task への自動チェーン用）
 *
 * 状態（実装コード・meta.yaml）は一切変更しない。データモデルは scripts/tasks/lib.mjs を再利用する。
 */

import { discoverTasks } from "./lib.mjs";

// 着手準備の分類:
//   ready   … open かつ依存がすべて done
//   waiting … open だが未充足の依存がある
//   blocked … status=blocked（依存以外の外部要因待ち）
// READY 内のサブ状態（verdict 由来の「次の一手」）:
//   run   … /run-task に投入可
//   rerun … verdict=FAIL かつ open → 再実装候補

const READY_KIND_RANK = { run: 0, rerun: 1 };

const READY_KIND_LABEL = {
    run: "即実行可",
    rerun: "再実装候補（前回 FAIL）",
};

/**
 * CLI 引数から出力形式とカテゴリ絞り込み条件を解析する。
 *
 * `--category=a,b` と `--category a,b` の双方を受け付ける。
 * @param {string[]} argv
 * @returns {{ json: boolean, readyOnly: boolean, categories: Set<string> | null }}
 */
export function parseNextArgs(argv) {
    let json = false;
    let readyOnly = false;
    const catList = [];

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--json") {
            json = true;
        } else if (arg === "--ready-only") {
            readyOnly = true;
        } else if (arg === "--category") {
            const next = argv[i + 1];
            if (!next || next.startsWith("--")) {
                throw new Error("--category にはカテゴリ名を指定してください");
            }
            catList.push(
                ...next
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
            );
            i++;
        } else if (arg.startsWith("--category=")) {
            const raw = arg.slice("--category=".length);
            const items = raw
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
            if (items.length === 0) {
                throw new Error("--category= にはカテゴリ名を指定してください");
            }
            catList.push(...items);
        }
    }

    return {
        json,
        readyOnly,
        categories: catList.length > 0 ? new Set(catList) : null,
    };
}

/** 依存先の done 充足状況を調べる（done 以外＝cancelled/superseded/blocked/open/missing は未充足扱い） */
function assessDeps(meta, byId) {
    const unmet = [];
    for (const depId of meta.depends_on) {
        const dep = byId.get(depId);
        const status = dep ? dep.status : "missing";
        if (status !== "done") unmet.push({ id: depId, status });
    }
    return unmet;
}

function classifyReadyKind(meta) {
    return meta.verdict === "FAIL" ? "rerun" : "run";
}

/**
 * 全タスクの依存マップを使って着手可否を判定し、必要なら指定カテゴリへ絞り込む。
 *
 * 他カテゴリのタスクへ依存している場合も正しく解決できるよう、`byId` は絞り込み前の全タスクから構築する。
 * @param {import("./lib.mjs").DiscoveredTask[]} tasks
 * @param {Set<string> | null} [categories]
 */
function assess(tasks, categories = null) {
    const byId = new Map(tasks.map((t) => [t.meta.id, t.meta]));
    const out = [];
    for (const t of tasks) {
        const m = t.meta;
        if (categories && !categories.has(m.category)) continue;
        if (m.status === "blocked") {
            out.push({ task: t, readiness: "blocked", readyKind: null, unmetDeps: [] });
            continue;
        }
        if (m.status !== "open") continue; // done / cancelled / superseded は対象外
        const unmetDeps = assessDeps(m, byId);
        if (unmetDeps.length > 0) {
            out.push({ task: t, readiness: "waiting", readyKind: null, unmetDeps });
        } else {
            out.push({
                task: t,
                readiness: "ready",
                readyKind: classifyReadyKind(m),
                unmetDeps: [],
            });
        }
    }
    return out;
}

/** READY の推奨順: 新規実装 → 再実装、次に created_at 昇順、最後に id */
function sortReady(a, b) {
    const k = READY_KIND_RANK[a.readyKind] - READY_KIND_RANK[b.readyKind];
    if (k !== 0) return k;
    const ca = a.task.meta.created_at ?? "";
    const cb = b.task.meta.created_at ?? "";
    if (ca !== cb) return ca.localeCompare(cb);
    return a.task.meta.id.localeCompare(b.task.meta.id);
}

/** WAITING/BLOCKED の表示順: id 順 */
function sortById(a, b) {
    return a.task.meta.id.localeCompare(b.task.meta.id);
}

function renderText(assessments, readyOnly) {
    const ready = assessments.filter((a) => a.readiness === "ready").sort(sortReady);
    const lines = [];

    const top = ready[0];
    if (top) {
        lines.push(`▶ 次に実行すべき: ${top.task.meta.id}  → /run-task ${top.task.dir}`);
    } else {
        lines.push("▶ 即着手できる open タスクはありません（下の WAITING/BLOCKED を参照）");
    }
    lines.push("");

    const renderReady = (kind) => {
        const group = ready.filter((a) => a.readyKind === kind);
        if (group.length === 0) return;
        lines.push(`## READY — ${READY_KIND_LABEL[kind]}（${group.length} 件）`);
        for (const a of group) {
            lines.push(`  - [${a.task.meta.category}] ${a.task.meta.id}`);
            lines.push(`        ${a.task.meta.title}`);
        }
        lines.push("");
    };
    renderReady("run");
    renderReady("rerun");

    if (readyOnly) return lines.join("\n").trimEnd();

    const waiting = assessments.filter((a) => a.readiness === "waiting").sort(sortById);
    if (waiting.length > 0) {
        lines.push(`## WAITING — 依存待ち（${waiting.length} 件）`);
        for (const a of waiting) {
            const blockers = a.unmetDeps.map((d) => `${d.id}(${d.status})`).join(", ");
            lines.push(`  - [${a.task.meta.category}] ${a.task.meta.id}`);
            lines.push(`        ${a.task.meta.title}`);
            lines.push(`        待機中の依存: ${blockers}`);
        }
        lines.push("");
    }

    const blocked = assessments.filter((a) => a.readiness === "blocked").sort(sortById);
    if (blocked.length > 0) {
        lines.push(`## BLOCKED — status=blocked（${blocked.length} 件・参考）`);
        for (const a of blocked) {
            lines.push(`  - [${a.task.meta.category}] ${a.task.meta.id}`);
            lines.push(`        ${a.task.meta.title}`);
            if (a.task.meta.blocked_reason) {
                lines.push(`        停止理由: ${a.task.meta.blocked_reason}`);
            }
        }
        lines.push("");
    }

    return lines.join("\n").trimEnd();
}

function toJson(assessments) {
    const pick = (a) => ({
        id: a.task.meta.id,
        dir: a.task.dir,
        title: a.task.meta.title,
        category: a.task.meta.category,
        readiness: a.readiness,
        readyKind: a.readyKind,
        blocked_reason: a.task.meta.blocked_reason ?? null,
        review: a.task.meta.review,
        verdict: a.task.meta.verdict,
        attempts: a.task.meta.attempts,
        created_at: a.task.meta.created_at,
        unmetDeps: a.unmetDeps,
    });
    const ready = assessments
        .filter((a) => a.readiness === "ready")
        .sort(sortReady)
        .map(pick);
    return {
        recommended: ready[0] ?? null,
        ready,
        waiting: assessments
            .filter((a) => a.readiness === "waiting")
            .sort(sortById)
            .map(pick),
        blocked: assessments
            .filter((a) => a.readiness === "blocked")
            .sort(sortById)
            .map(pick),
    };
}

async function main() {
    let opts;
    try {
        opts = parseNextArgs(process.argv.slice(2));
    } catch (error) {
        console.error(`エラー: ${error.message}`);
        process.exit(1);
    }
    const tasks = await discoverTasks();
    const assessments = assess(tasks, opts.categories);

    if (opts.json) {
        const result = toJson(assessments);
        const filtered = opts.readyOnly
            ? { recommended: result.recommended, ready: result.ready }
            : result;
        console.log(JSON.stringify(filtered, null, 2));
        return;
    }
    console.log(renderText(assessments, opts.readyOnly));
}

if (import.meta.main) {
    await main();
}
