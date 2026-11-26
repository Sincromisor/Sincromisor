#!/usr/bin/env node

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as yamlParse } from "yaml";
import {
    findPrivateArtifacts,
    hasJapaneseText,
    isStatus,
    listDirs,
    readMeta,
    STATUSES,
    TASKS_ROOT,
    TERMINAL_STATUSES,
} from "./lib.mjs";

// meta.yamlは個別に検証する。レビュー記録や補助ディレクトリの有無は完了条件にしない。
const REQUIRED_FILES = ["task.md"];
const REVIEWS = ["APPROVED", "NEEDS_REVISION"];
const VERDICTS = ["PASS", "FAIL"];
/** 既存の英語タイトルを履歴として残し、新規タスクだけを厳格化する境界日。 */
const JAPANESE_TITLE_REQUIRED_FROM = "2026-08-24";
const META_KEYS = [
    "id",
    "title",
    "category",
    "status",
    "depends_on",
    "superseded_by",
    "review",
    "reviewed_sha",
    "verdict",
    "attempts",
    "legacy_ids",
    "created_at",
    "closed_at",
];

function isStringOrNull(value) {
    return typeof value === "string" || value == null;
}

function formatAllowed(values) {
    return values.join("|");
}

function addIssue(issues, taskId, message) {
    issues.push(`${taskId}: ${message}`);
}

function isDateString(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isLegacyTerminalWithoutClosedAt(meta) {
    return meta.closed_at == null && meta.created_at == null && meta.attempts === 0;
}

async function readRawMeta(metaPath, fallbackTaskId, issues) {
    try {
        return yamlParse(await readFile(metaPath, "utf8")) ?? {};
    } catch (error) {
        addIssue(issues, fallbackTaskId, `meta.yaml parse failed: ${error.message}`);
        return null;
    }
}

function isReview(value) {
    return typeof value === "string" && REVIEWS.includes(value);
}

function isVerdict(value) {
    return typeof value === "string" && VERDICTS.includes(value);
}

async function collectTaskDirs(root) {
    const dirs = [];
    for (const category of await listDirs(root)) {
        const categoryDir = join(root, category);
        for (const name of await listDirs(categoryDir)) {
            if (name.startsWith("task-")) dirs.push({ category, dir: join(categoryDir, name), name });
        }
    }
    return dirs.sort((a, b) => a.dir.localeCompare(b.dir));
}

/**
 * タスク間の有向辺（`depends_on` または `superseded_by`）から自己参照・循環参照を検出する。
 *
 * 同一の閉路を探索開始点の違いで重複報告しないよう、閉路内の辞書順最小IDを起点に回転して正規化する。
 * 存在しない参照先は個別検査で報告済みのため、ここでは実在するタスク間の辺だけを辿る。
 *
 * @param {Map<string, { dir: string, meta: import("./lib.mjs").TaskMeta }>} taskMap
 * @param {(meta: import("./lib.mjs").TaskMeta) => string[]} getTargets
 * @returns {Array<{ startId: string, path: string }>}
 */
function findGraphCycles(taskMap, getTargets) {
    /** @type {Map<string, number>} 0/未登録=未訪問, 1=訪問中, 2=訪問完了 */
    const state = new Map();
    /** @type {string[]} */
    const stack = [];
    const seen = new Set();
    /** @type {Array<{ startId: string, path: string }>} */
    const cycles = [];

    function visit(id) {
        state.set(id, 1);
        stack.push(id);
        const entry = taskMap.get(id);
        const targets = entry ? getTargets(entry.meta) : [];
        for (const nextId of targets) {
            if (!taskMap.has(nextId)) continue;
            const nextState = state.get(nextId) ?? 0;
            if (nextState === 1) {
                const loop = stack.slice(stack.indexOf(nextId));
                let minIdx = 0;
                for (let i = 1; i < loop.length; i++) {
                    if (loop[i].localeCompare(loop[minIdx]) < 0) minIdx = i;
                }
                const rotated = [...loop.slice(minIdx), ...loop.slice(0, minIdx)];
                const path = [...rotated, rotated[0]].join(" -> ");
                if (!seen.has(path)) {
                    seen.add(path);
                    cycles.push({ startId: rotated[0], path });
                }
            } else if (nextState === 0) {
                visit(nextId);
            }
        }
        stack.pop();
        state.set(id, 2);
    }

    for (const id of [...taskMap.keys()].sort()) {
        if ((state.get(id) ?? 0) === 0) visit(id);
    }
    return cycles;
}

const taskDirs = await collectTaskDirs(TASKS_ROOT);
const issues = [];
const metas = new Map();

for (const task of taskDirs) {
    const taskId = task.name;
    const metaPath = join(task.dir, "meta.yaml");
    if (!existsSync(metaPath)) {
        addIssue(issues, taskId, "missing meta.yaml");
        continue;
    }

    const raw = await readRawMeta(metaPath, taskId, issues);
    if (!raw) continue;

    for (const key of META_KEYS) {
        if (!(key in raw)) addIssue(issues, taskId, `meta.yaml missing key: ${key}`);
    }

    if (raw.id !== taskId) addIssue(issues, taskId, `meta.id must match directory name (${taskId})`);
    if (raw.category !== task.category) addIssue(issues, taskId, `meta.category must match category directory (${task.category})`);
    if (typeof raw.title !== "string" || raw.title.trim() === "") {
        addIssue(issues, taskId, "title must be a non-empty string");
    } else if (
        isDateString(raw.created_at) &&
        raw.created_at >= JAPANESE_TITLE_REQUIRED_FROM &&
        !hasJapaneseText(raw.title)
    ) {
        addIssue(issues, taskId, "title には内容を説明する日本語が必要です");
    }
    if (!isStatus(raw.status)) addIssue(issues, taskId, `status must be one of ${formatAllowed(STATUSES)}`);
    if ("blocked_reason" in raw && !isStringOrNull(raw.blocked_reason)) {
        addIssue(issues, taskId, "blocked_reason must be a string or null");
    } else if (typeof raw.blocked_reason === "string" && raw.blocked_reason.trim() === "") {
        addIssue(issues, taskId, "blocked_reason must not be an empty string");
    }
    if (!Array.isArray(raw.depends_on)) addIssue(issues, taskId, "depends_on must be an array");
    if (!isStringOrNull(raw.superseded_by)) addIssue(issues, taskId, "superseded_by must be a string or null");
    if (raw.review != null && !isReview(raw.review)) addIssue(issues, taskId, `review must be ${formatAllowed(REVIEWS)} or null`);
    if (
        raw.reviewed_sha != null &&
        (typeof raw.reviewed_sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(raw.reviewed_sha))
    ) {
        addIssue(issues, taskId, "reviewed_sha must be null or a 7-40 character hex commit SHA");
    }
    if (raw.verdict != null && !isVerdict(raw.verdict)) addIssue(issues, taskId, `verdict must be ${formatAllowed(VERDICTS)} or null`);
    if (!Number.isInteger(raw.attempts) || raw.attempts < 0) addIssue(issues, taskId, "attempts must be a non-negative integer");
    if (!Array.isArray(raw.legacy_ids)) addIssue(issues, taskId, "legacy_ids must be an array");
    if (!isStringOrNull(raw.created_at)) addIssue(issues, taskId, "created_at must be a string or null");
    if (!isStringOrNull(raw.closed_at)) addIssue(issues, taskId, "closed_at must be a string or null");

    const meta = await readMeta(metaPath);
    const isTerminal = TERMINAL_STATUSES.includes(meta.status);
    if (meta.status === "done" && meta.verdict !== "PASS") addIssue(issues, taskId, "status=done requires verdict=PASS");
    if (meta.status !== "done" && meta.verdict === "PASS") addIssue(issues, taskId, "verdict=PASS requires status=done");
    if (isTerminal && !meta.closed_at && !isLegacyTerminalWithoutClosedAt(meta)) {
        addIssue(issues, taskId, "terminal status requires closed_at");
    }
    if (!isTerminal && meta.closed_at) addIssue(issues, taskId, "closed_at is only valid for terminal status");
    if (meta.closed_at && !isDateString(meta.closed_at)) addIssue(issues, taskId, "closed_at must use YYYY-MM-DD");
    if (meta.status === "superseded" && !meta.superseded_by) addIssue(issues, taskId, "status=superseded requires superseded_by");
    if (meta.superseded_by && meta.status !== "superseded") addIssue(issues, taskId, "superseded_by is only valid with status=superseded");
    if (meta.blocked_reason && meta.status !== "blocked") {
        addIssue(issues, taskId, "blocked_reason is only valid with status=blocked");
    }

    for (const fileName of REQUIRED_FILES) {
        if (!existsSync(join(task.dir, fileName))) addIssue(issues, taskId, `missing ${fileName}`);
    }

    // 通常変更でも非公開・未加工・5 MiB超の成果物混入を検出する。
    for (const violation of await findPrivateArtifacts(task.dir)) {
        addIssue(issues, taskId, `private or oversized task artifact: ${violation}`);
    }

    if (metas.has(meta.id)) addIssue(issues, taskId, `duplicate task id also used by ${metas.get(meta.id).dir}`);
    metas.set(meta.id, { dir: task.dir, meta });
}

for (const { meta } of metas.values()) {
    const isActive = !TERMINAL_STATUSES.includes(meta.status);
    for (const dependency of meta.depends_on) {
        const depEntry = metas.get(dependency);
        if (!depEntry) {
            addIssue(issues, meta.id, `depends_on references missing task: ${dependency}`);
            continue;
        }
        // 完了済みタスクの過去依存は履歴として許容し、進行中タスクの無効依存のみ更新を促す。
        if (
            isActive &&
            (depEntry.meta.status === "cancelled" || depEntry.meta.status === "superseded")
        ) {
            addIssue(
                issues,
                meta.id,
                `depends_on references ${depEntry.meta.status} task ${dependency} (update or remove dependency)`,
            );
        }
    }
    if (meta.superseded_by && !metas.has(meta.superseded_by)) {
        addIssue(issues, meta.id, `superseded_by references missing task: ${meta.superseded_by}`);
    }
}

for (const cycle of findGraphCycles(metas, (meta) => meta.depends_on)) {
    addIssue(issues, cycle.startId, `depends_on cycle detected: ${cycle.path}`);
}
for (const cycle of findGraphCycles(metas, (meta) => (meta.superseded_by ? [meta.superseded_by] : []))) {
    addIssue(issues, cycle.startId, `superseded_by cycle detected: ${cycle.path}`);
}

if (issues.length > 0) {
    console.error(`tasks:check failed with ${issues.length} issue(s)`);
    for (const issue of issues) console.error(`- ${issue}`);
    process.exit(1);
}

const byStatus = new Map();
for (const { meta } of metas.values()) byStatus.set(meta.status, (byStatus.get(meta.status) ?? 0) + 1);
const statusSummary = [...byStatus.entries()]
    .sort(([a], [b]) => STATUSES.indexOf(a) - STATUSES.indexOf(b))
    .map(([status, count]) => `${status}=${count}`)
    .join(", ");
console.log(`tasks:check passed: ${metas.size} task(s), ${taskDirs.length} task directorie(s), ${statusSummary}`);
