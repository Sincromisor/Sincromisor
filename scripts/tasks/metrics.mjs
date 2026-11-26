#!/usr/bin/env node
/**
 * タスク実績（リードタイム・サブエージェント実行・トークン消費）を集計して表示する（読み取り専用）。
 * Node / Bun 両対応・依存は yaml のみ。
 *
 *   node scripts/tasks/metrics.mjs                            # 進行中 + 直近完了タスクのサマリと統計
 *   node scripts/tasks/metrics.mjs --all                      # 全タスクのテーブルを表示
 *   node scripts/tasks/metrics.mjs --category=task-management # 指定カテゴリに絞って集計・表示
 *   node scripts/tasks/metrics.mjs <task-dir>                 # 1 タスクの詳細（エージェント実行の内訳）
 *   node scripts/tasks/metrics.mjs --json                     # 機械連携用 JSON（対象タスク全件）
 *
 * データソース:
 *   1. git タイムスタンプ — `TASKS_ROOT` 配下を対象とした 1 回の `git log` 出力から、各タスクディレクトリに
 *      触れた初回コミット・最終コミット・コミット数を一括復元する。
 *   2. .claude/metrics/agent-runs.jsonl — PostToolUse hook（scripts/metrics/logAgentRun.mjs）が
 *      追記するサブエージェント実行ログ（duration / input・output・cache トークン）。
 *
 * 統計では、旧 `documents/tasks` からの一括移行タスク（`legacy_ids` 保有または `attempts=0` かつ `closed_at=null` の完了タスク）と、
 * 現行運用で起票・完了したタスクを分離して平均リードタイムを算出する。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { discoverTasks, TASKS_ROOT } from "./lib.mjs";

const RUNS_PATH = ".claude/metrics/agent-runs.jsonl";
const DEFAULT_RECENT_DONE_LIMIT = 20;
/** 全タスク分の `git log --name-only` 出力を一度に受け取るためのバッファ上限（64 MiB）。 */
const GIT_LOG_MAX_BUFFER = 64 * 1024 * 1024;

function fail(msg) {
    console.error(`エラー: ${msg}`);
    process.exit(1);
}

/**
 * `git log --format="COMMIT %ct" --name-only -- <tasksRoot>` の出力から、
 * タスクディレクトリ単位の初回・最終コミット時刻とコミット数を集計する純粋関数。
 *
 * 同一コミット内で同じタスク配下の複数ファイルが変更されても 1 コミットとして数え、
 * 従来の `git log -- <dir>` 個別実行と同じ意味を保ちながらプロセス起動を 1 回に抑える。
 *
 * @param {string} logOutput
 * @param {string} [tasksRoot]
 * @returns {Map<string, { first: number, last: number, count: number }>}
 */
export function parseGitTaskHistory(logOutput, tasksRoot = TASKS_ROOT) {
    const normalizedRoot = tasksRoot.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    const rootPrefix = `${normalizedRoot}/`;
    /** @type {Map<string, { first: number, last: number, count: number }>} */
    const stats = new Map();

    let currentTs = null;
    /** @type {Set<string>} */
    let touchedInCommit = new Set();

    const flushCommit = () => {
        if (currentTs === null || Number.isNaN(currentTs)) return;
        for (const taskDir of touchedInCommit) {
            const prev = stats.get(taskDir);
            if (!prev) {
                stats.set(taskDir, { first: currentTs, last: currentTs, count: 1 });
            } else {
                if (currentTs < prev.first) prev.first = currentTs;
                if (currentTs > prev.last) prev.last = currentTs;
                prev.count += 1;
            }
        }
    };

    for (const rawLine of logOutput.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith("COMMIT ")) {
            flushCommit();
            currentTs = Number(line.slice("COMMIT ".length).trim());
            touchedInCommit = new Set();
            continue;
        }
        const normalizedPath = line.replaceAll("\\", "/");
        if (!normalizedPath.startsWith(rootPrefix)) continue;
        const rest = normalizedPath.slice(rootPrefix.length);
        const parts = rest.split("/");
        if (parts.length >= 2 && parts[1].startsWith("task-")) {
            touchedInCommit.add(`${normalizedRoot}/${parts[0]}/${parts[1]}`);
        }
    }
    flushCommit();
    return stats;
}

/**
 * 旧 `documents/tasks` レイアウトからの移行互換タスクかどうかを判定する。
 *
 * 移行タスクは一括移行コミットと後続メタデータ整備コミットの時刻差を持つため、
 * 現行運用の平均リードタイム統計から分離して集計する。
 *
 * @param {import("./lib.mjs").TaskMeta} meta
 * @returns {boolean}
 */
export function isLegacyMigratedTask(meta) {
    const legacyIds = Array.isArray(meta.extra?.legacy_ids) ? meta.extra.legacy_ids : [];
    if (legacyIds.length > 0) return true;
    return meta.status === "done" && meta.attempts === 0 && meta.closed_at === null;
}

/**
 * 完了タスクのリードタイム統計を現行運用分と旧移行分に分離して算出する純粋関数。
 *
 * @param {Array<{ status: string, leadTimeSec: number | null, isLegacy: boolean }>} metrics
 */
export function summarizeLeadTimes(metrics) {
    const calc = (items) => {
        const valid = items
            .filter((m) => m.status === "done" && m.leadTimeSec !== null)
            .map((m) => m.leadTimeSec)
            .sort((a, b) => a - b);
        if (valid.length === 0) return { count: 0, avgSec: null, medianSec: null };
        const sum = valid.reduce((acc, v) => acc + v, 0);
        const mid = Math.floor(valid.length / 2);
        const medianSec =
            valid.length % 2 === 1
                ? valid[mid]
                : Math.round((valid[mid - 1] + valid[mid]) / 2);
        return {
            count: valid.length,
            avgSec: Math.round(sum / valid.length),
            medianSec,
        };
    };

    return {
        currentDone: calc(metrics.filter((m) => !m.isLegacy)),
        legacyDone: calc(metrics.filter((m) => m.isLegacy)),
    };
}

/**
 * CLI 引数を解析する。
 * @param {string[]} argv
 */
export function parseMetricsArgs(argv) {
    let json = false;
    let all = false;
    let recentLimit = DEFAULT_RECENT_DONE_LIMIT;
    const catList = [];
    let target = null;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--json") {
            json = true;
        } else if (arg === "--all") {
            all = true;
        } else if (arg === "--category") {
            const next = argv[i + 1];
            if (!next || next.startsWith("--")) {
                throw new Error("--category にはカテゴリ名を指定してください");
            }
            catList.push(...next.split(",").map((s) => s.trim()).filter(Boolean));
            i++;
        } else if (arg.startsWith("--category=")) {
            const items = arg
                .slice("--category=".length)
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
            if (items.length === 0) {
                throw new Error("--category= にはカテゴリ名を指定してください");
            }
            catList.push(...items);
        } else if (arg.startsWith("--limit=")) {
            const n = Number(arg.slice("--limit=".length));
            if (!Number.isInteger(n) || n < 0) throw new Error("--limit には 0 以上の整数を指定してください");
            recentLimit = n;
        } else if (!arg.startsWith("--") && target === null) {
            target = arg;
        } else {
            throw new Error(`未知の引数です: ${arg}`);
        }
    }

    return {
        json,
        all,
        recentLimit,
        categories: catList.length > 0 ? new Set(catList) : null,
        target,
    };
}

function loadGitHistoryMap(tasksRoot = TASKS_ROOT) {
    try {
        const out = execFileSync(
            "git",
            ["-c", "core.quotePath=false", "log", "--format=COMMIT %ct", "--name-only", "--", tasksRoot],
            { encoding: "utf8", maxBuffer: GIT_LOG_MAX_BUFFER },
        );
        return parseGitTaskHistory(out, tasksRoot);
    } catch {
        return new Map();
    }
}

async function loadAgentRuns() {
    if (!existsSync(RUNS_PATH)) return [];
    const runs = [];
    for (const line of (await readFile(RUNS_PATH, "utf8")).split("\n")) {
        if (!line.trim()) continue;
        try {
            const r = JSON.parse(line);
            runs.push({
                ts: r.ts ?? null,
                agent: r.agent ?? null,
                description: r.description ?? null,
                task: r.task ?? null,
                duration_ms: r.duration_ms ?? null,
                tokens: {
                    input: r.tokens?.input ?? null,
                    output: r.tokens?.output ?? null,
                    cache_read: r.tokens?.cache_read ?? null,
                    cache_creation: r.tokens?.cache_creation ?? null,
                    total: r.tokens?.total ?? null,
                },
            });
        } catch {
            // 壊れた行は集計から黙って外す（手編集等への耐性）
        }
    }
    return runs;
}

function fmtDuration(sec) {
    if (sec === null) return "-";
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.round(sec / 60)}m`;
    return `${(sec / 3600).toFixed(1)}h`;
}

function fmtTokens(n) {
    if (n === null) return "-";
    return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

function sumTokens(runs) {
    let output = null;
    let total = null;
    for (const r of runs) {
        if (r.tokens.output !== null) output = (output ?? 0) + r.tokens.output;
        if (r.tokens.total !== null) total = (total ?? 0) + r.tokens.total;
    }
    return { output, total };
}

async function collect(categories = null) {
    const tasks = await discoverTasks();
    const historyMap = loadGitHistoryMap(TASKS_ROOT);
    const allRuns = await loadAgentRuns();
    /** @type {Map<string, typeof allRuns>} */
    const runsByTaskId = new Map();
    for (const r of allRuns) {
        if (r.task === null) continue;
        const id = basename(r.task);
        const list = runsByTaskId.get(id) ?? [];
        list.push(r);
        runsByTaskId.set(id, list);
    }

    const out = [];
    for (const t of tasks) {
        if (categories && !categories.has(t.meta.category)) continue;
        const normalizedDir = t.dir.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
        const gitStat = historyMap.get(normalizedDir) ?? { first: null, last: null, count: 0 };
        const agentRuns = runsByTaskId.get(t.meta.id) ?? [];
        out.push({
            id: t.meta.id,
            category: t.meta.category,
            status: t.meta.status,
            verdict: t.meta.verdict,
            attempts: t.meta.attempts,
            isLegacy: isLegacyMigratedTask(t.meta),
            firstCommitAt: gitStat.first,
            lastCommitAt: gitStat.last,
            leadTimeSec:
                gitStat.first !== null && gitStat.last !== null && gitStat.last >= gitStat.first
                    ? gitStat.last - gitStat.first
                    : null,
            commits: gitStat.count,
            agentRuns,
        });
    }
    return out;
}

function selectSummaryRows(metrics, showAll, recentLimit) {
    if (showAll) return { rows: metrics, omittedCount: 0 };
    const active = metrics.filter((m) => m.status === "open" || m.status === "blocked");
    const done = metrics
        .filter((m) => m.status === "done")
        .sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0) || b.id.localeCompare(a.id));
    const recentDone = done.slice(0, recentLimit);
    const rows = [...active, ...recentDone];
    return { rows, omittedCount: metrics.length - rows.length };
}

function printSummary(metrics, opts) {
    const { rows, omittedCount } = selectSummaryRows(metrics, opts.all, opts.recentLimit);
    console.log(
        "id | category | status | verdict | attempts | lead(起票→最終commit) | commits | agent実行 | tokens(out/total)",
    );
    console.log("---|---|---|---|---|---|---|---|---");
    for (const m of rows) {
        const tok = sumTokens(m.agentRuns);
        console.log(
            [
                m.id,
                m.category,
                m.status,
                m.verdict ?? "-",
                m.attempts,
                fmtDuration(m.leadTimeSec),
                m.commits,
                m.agentRuns.length || "-",
                `${fmtTokens(tok.output)}/${fmtTokens(tok.total)}`,
            ].join(" | "),
        );
    }
    if (omittedCount > 0) {
        console.log(
            `\n（進行中タスクと直近完了 ${opts.recentLimit} 件を表示。過去完了・取消など残り ${omittedCount} 件は --all で表示）`,
        );
    }

    const { currentDone, legacyDone } = summarizeLeadTimes(metrics);
    console.log("");
    if (currentDone.count > 0) {
        console.log(
            `現行運用の done タスク ${currentDone.count} 件: 平均リードタイム ${fmtDuration(currentDone.avgSec)}（中央値 ${fmtDuration(currentDone.medianSec)}）`,
        );
    } else {
        console.log("現行運用の done タスク: 0 件");
    }
    if (legacyDone.count > 0) {
        console.log(
            `旧レイアウト移行の done タスク ${legacyDone.count} 件（参考・一括更新差を含む）: 平均 ${fmtDuration(legacyDone.avgSec)}`,
        );
    }

    if (metrics.length > 0 && metrics.every((m) => m.agentRuns.length === 0)) {
        console.log(
            `（agent 実行ログなし: ${RUNS_PATH} が未生成。PostToolUse hook 導入後のサブエージェント実行から記録される）`,
        );
    }
}

function printDetail(m) {
    console.log(`# ${m.id}`);
    console.log(
        `category=${m.category} status=${m.status} verdict=${m.verdict ?? "-"} attempts=${m.attempts}${m.isLegacy ? " (legacy移行)" : ""}`,
    );
    console.log(
        `リードタイム: ${fmtDuration(m.leadTimeSec)}（起票 ${m.firstCommitAt ? new Date(m.firstCommitAt * 1000).toISOString() : "-"} → 最終 ${m.lastCommitAt ? new Date(m.lastCommitAt * 1000).toISOString() : "-"} / ${m.commits} commits）`,
    );
    if (m.agentRuns.length === 0) {
        console.log("agent 実行ログ: なし");
        return;
    }
    console.log(`\nagent 実行 ${m.agentRuns.length} 件:`);
    for (const r of m.agentRuns) {
        const dur = r.duration_ms !== null ? fmtDuration(Math.round(r.duration_ms / 1000)) : "-";
        console.log(
            `- ${r.ts ?? "-"} ${r.agent ?? "?"} (${r.description ?? ""}) duration=${dur} ` +
                `in=${fmtTokens(r.tokens.input)} out=${fmtTokens(r.tokens.output)} ` +
                `cache_r=${fmtTokens(r.tokens.cache_read)} cache_w=${fmtTokens(r.tokens.cache_creation)} total=${fmtTokens(r.tokens.total)}`,
        );
    }
    const tok = sumTokens(m.agentRuns);
    console.log(`合計 tokens: out=${fmtTokens(tok.output)} total=${fmtTokens(tok.total)}`);
}

async function main() {
    let opts;
    try {
        opts = parseMetricsArgs(process.argv.slice(2));
    } catch (error) {
        fail(error.message);
    }

    const metrics = await collect(opts.categories);
    if (opts.target) {
        const id = basename(opts.target.replace(/\/+$/, ""));
        const m = metrics.find((x) => x.id === id);
        if (!m) fail(`タスクが見つかりません: ${opts.target}（${TASKS_ROOT}/<category>/${id} を確認）`);
        if (opts.json) console.log(JSON.stringify(m, null, 2));
        else printDetail(m);
        return;
    }
    if (opts.json) console.log(JSON.stringify(metrics, null, 2));
    else printSummary(metrics, opts);
}

if (import.meta.main) {
    await main();
}
