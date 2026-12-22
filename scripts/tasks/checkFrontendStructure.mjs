#!/usr/bin/env node

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import {
    countPhysicalLines,
    isForbiddenCatchAllFilename,
    readBaseRevision,
    readChangedFiles,
    readFileAtRevision,
    resolveCommit,
    toRepoPath,
} from "./structureCheckLib.mjs";

const SOURCE_ROOT = "sincromisor-frontend/src";
const LINE_LIMIT = 300;
// 理由は同じ行に必要。改行後のコードを理由として受理しない。
const EXCEPTION_PATTERN = /\/\/ reason: structure-threshold-exception[ \t]+\S/;

// テストと型宣言は実装の分割基準から除外する。
function isFrontendSourceFile(path) {
    if (!path.startsWith(`${SOURCE_ROOT}/`)) return false;
    if (path.includes("/__tests__/")) return false;
    if (path.endsWith(".d.ts")) return false;
    if (path.endsWith(".test.ts") || path.endsWith(".test.tsx")) return false;
    return path.endsWith(".ts") || path.endsWith(".tsx");
}

// 既存超過の一覧は作業ツリー全体から作り、厳格な対象選択とは分ける。
async function listSourceFiles(dir) {
    const files = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await listSourceFiles(path)));
            continue;
        }
        if (!entry.isFile()) continue;
        const repoPath = toRepoPath(relative(process.cwd(), path));
        if (isFrontendSourceFile(repoPath)) files.push(repoPath);
    }
    return files.sort((a, b) => a.localeCompare(b));
}

async function inspectFile(path) {
    const content = await readFile(path, "utf8");
    return {
        lineCount: countPhysicalLines(content),
        path,
        hasException: EXCEPTION_PATTERN.test(content),
    };
}

function sortByLineCountThenPath(a, b) {
    return a.lineCount - b.lineCount || a.path.localeCompare(b.path);
}

/** フロントエンド TS/TSX の構造上限・例外ファイルの肥大・新規禁止ファイル名を検査する。 */
export async function runFrontendStructureCheck(revision) {
    const strictFiles = new Set(
        (await readChangedFiles(revision, SOURCE_ROOT)).filter(isFrontendSourceFile),
    );
    const sourceFiles = await listSourceFiles(SOURCE_ROOT);
    const reports = (await Promise.all(sourceFiles.map(inspectFile))).sort(sortByLineCountThenPath);
    const oversized = reports.filter((report) => report.lineCount > LINE_LIMIT);

    for (const report of oversized) {
        console.log(`${report.lineCount} ${report.path}`);
    }

    const strictOversized = oversized.filter((report) => strictFiles.has(report.path));
    const strictFailures = [];
    const strictWarnings = [];
    const growthFailures = [];
    const forbiddenNameFailures = [];

    // 変更対象の比較元行数を調べ、例外ファイルの純増と新規の寄せ集めファイル名を拒否する。
    const baseContents = new Map(
        await Promise.all(
            [...strictFiles].map(async (path) => [path, await readFileAtRevision(revision, path)]),
        ),
    );

    for (const path of [...strictFiles].sort((a, b) => a.localeCompare(b))) {
        if (baseContents.get(path) === null && isForbiddenCatchAllFilename(path)) {
            forbiddenNameFailures.push(path);
        }
    }

    for (const report of strictOversized) {
        if (!report.hasException) {
            strictFailures.push(report);
            continue;
        }
        const baseContent = baseContents.get(report.path);
        const baseLines = baseContent === null ? null : countPhysicalLines(baseContent);
        if (baseLines !== null && baseLines > LINE_LIMIT && report.lineCount > baseLines) {
            growthFailures.push({ ...report, baseLines });
            continue;
        }
        strictWarnings.push(report);
    }

    for (const report of strictWarnings.sort(sortByLineCountThenPath)) {
        console.warn(
            `frontend-structure: warning: ${report.path} has ${report.lineCount} line(s), accepted by structure-threshold-exception`,
        );
    }

    if (strictFailures.length > 0) {
        console.error(
            `frontend-structure: ${strictFailures.length} strict target file(s) exceed ${LINE_LIMIT} line(s)`,
        );
        for (const report of strictFailures.sort(sortByLineCountThenPath)) {
            console.error(`- ${report.lineCount} ${report.path}`);
        }
    }
    if (growthFailures.length > 0) {
        console.error(
            `frontend-structure: ${growthFailures.length} exception file(s) grew beyond previous line count`,
        );
        for (const report of growthFailures.sort(sortByLineCountThenPath)) {
            console.error(
                `- ${report.baseLines} -> ${report.lineCount} ${report.path} (split instead of growing an exception file)`,
            );
        }
    }
    if (forbiddenNameFailures.length > 0) {
        console.error(
            `frontend-structure: ${forbiddenNameFailures.length} new file(s) use a forbidden catch-all name (*Helpers/*Utils/*Common)`,
        );
        for (const path of forbiddenNameFailures) {
            console.error(`- ${path}`);
        }
    }

    const totalFailures =
        strictFailures.length + growthFailures.length + forbiddenNameFailures.length;
    if (totalFailures > 0) {
        return { ok: false, inventory: oversized.length, strict: strictFiles.size, warnings: strictWarnings.length, failures: totalFailures };
    }

    console.log(
        `frontend-structure: inventory=${oversized.length}, strict=${strictFiles.size}, warnings=${strictWarnings.length}, failures=0`,
    );
    return { ok: true, inventory: oversized.length, strict: strictFiles.size, warnings: strictWarnings.length, failures: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    let revision;
    try {
        revision = await resolveCommit(readBaseRevision());
    } catch (error) {
        console.error(`frontend-structure: target selection failed: ${error.message}`);
        process.exit(1);
    }
    let result;
    try {
        result = await runFrontendStructureCheck(revision);
    } catch (error) {
        console.error(`frontend-structure: target selection failed: ${error.message}`);
        process.exit(1);
    }
    if (!result.ok) process.exit(1);
}
