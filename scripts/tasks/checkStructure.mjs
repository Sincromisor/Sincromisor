#!/usr/bin/env node
/**
 * フロントエンド（TS/TSX）とバックエンド（Python/Go）の変更ファイルに対する統合構造検査。
 *
 * - フロントエンド: 物理 300 行上限・既存例外ファイルの純増拒否・新規禁止ファイル名拒否
 * - Python / Go: コード 300 行上限（空行・コメント・import/package 除外）・既存例外の純増拒否・新規禁止ファイル名拒否
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { runFrontendStructureCheck } from "./checkFrontendStructure.mjs";
import {
    countBackendCodeLines,
    isForbiddenCatchAllFilename,
    readChangedFiles,
    readFileAtRevision,
    resolveCommit,
} from "./structureCheckLib.mjs";

const BACKEND_ROOT = "sincromisor-server";
const BACKEND_CODE_LINE_LIMIT = 300;
const PY_EXCEPTION = /# reason: structure-threshold-exception[ \t]+\S/;
const GO_EXCEPTION = /\/\/ reason: structure-threshold-exception[ \t]+\S/;

function classifyBackendSource(repoPath) {
    if (!repoPath.startsWith(`${BACKEND_ROOT}/`)) return null;
    if (repoPath.includes("/vendor/")) return null;
    if (repoPath.includes("/tests/") || repoPath.includes("/__tests__/")) return null;
    if (repoPath.endsWith(".py")) {
        const base = repoPath.split("/").pop() ?? "";
        if (base.startsWith("test_") || base.endsWith("_test.py")) return null;
        return "py";
    }
    if (repoPath.endsWith(".go")) {
        if (repoPath.endsWith("_test.go")) return null;
        return "go";
    }
    return null;
}

/** バックエンド Python / Go の変更対象に対する構造上限・例外純増・新規禁止ファイル名を検査する。 */
export async function runBackendStructureCheck(revision) {
    if (!existsSync(BACKEND_ROOT)) {
        console.log("backend-structure: strict=0, warnings=0, failures=0");
        return { ok: true, strict: 0, warnings: 0, failures: 0 };
    }
    const changed = (await readChangedFiles(revision, BACKEND_ROOT)).filter(
        (path) => classifyBackendSource(path) !== null,
    );
    const strictFailures = [];
    const growthFailures = [];
    const forbiddenNameFailures = [];
    const warnings = [];

    for (const path of changed) {
        const lang = classifyBackendSource(path);
        const content = await readFile(path, "utf8");
        const codeLines = countBackendCodeLines(content, lang);
        const hasException =
            lang === "py" ? PY_EXCEPTION.test(content) : GO_EXCEPTION.test(content);
        const baseContent = await readFileAtRevision(revision, path);
        const baseCodeLines =
            baseContent === null ? null : countBackendCodeLines(baseContent, lang);

        if (baseContent === null && isForbiddenCatchAllFilename(path)) {
            forbiddenNameFailures.push(path);
        }
        if (codeLines <= BACKEND_CODE_LINE_LIMIT) continue;

        if (!hasException) {
            // 既存の基準超過ファイルへ触れ、かつ行数を増やしていない場合は既存負債として警告に留める。
            if (baseCodeLines !== null && baseCodeLines > BACKEND_CODE_LINE_LIMIT && codeLines <= baseCodeLines) {
                warnings.push({ path, codeLines, reason: "existing-oversized-unchanged" });
            } else {
                strictFailures.push({ path, codeLines });
            }
            continue;
        }
        if (baseCodeLines !== null && baseCodeLines > BACKEND_CODE_LINE_LIMIT && codeLines > baseCodeLines) {
            growthFailures.push({ path, codeLines, baseCodeLines });
            continue;
        }
        warnings.push({ path, codeLines, reason: "exception" });
    }

    for (const item of warnings) {
        const detail =
            item.reason === "exception"
                ? "accepted by structure-threshold-exception"
                : "pre-existing oversized file (not grown)";
        console.warn(`backend-structure: warning: ${item.path} has ${item.codeLines} code line(s), ${detail}`);
    }
    if (strictFailures.length > 0) {
        console.error(
            `backend-structure: ${strictFailures.length} strict target file(s) exceed ${BACKEND_CODE_LINE_LIMIT} code line(s)`,
        );
        for (const item of strictFailures) {
            console.error(`- ${item.codeLines} ${item.path}`);
        }
    }
    if (growthFailures.length > 0) {
        console.error(
            `backend-structure: ${growthFailures.length} exception file(s) grew beyond previous code line count`,
        );
        for (const item of growthFailures) {
            console.error(
                `- ${item.baseCodeLines} -> ${item.codeLines} ${item.path} (split instead of growing an exception file)`,
            );
        }
    }
    if (forbiddenNameFailures.length > 0) {
        console.error(
            `backend-structure: ${forbiddenNameFailures.length} new file(s) use a forbidden catch-all name (*helpers/*utils/*common)`,
        );
        for (const path of forbiddenNameFailures) {
            console.error(`- ${path}`);
        }
    }

    const totalFailures =
        strictFailures.length + growthFailures.length + forbiddenNameFailures.length;
    if (totalFailures > 0) {
        return { ok: false, strict: changed.length, warnings: warnings.length, failures: totalFailures };
    }
    console.log(
        `backend-structure: strict=${changed.length}, warnings=${warnings.length}, failures=0`,
    );
    return { ok: true, strict: changed.length, warnings: warnings.length, failures: 0 };
}

/** 構造検査のCLI引数を解釈する。未知の引数や重複指定は検査成功にせず失敗させる。 */
export function parseStructureArgs(argv = process.argv.slice(2)) {
    let base = "HEAD";
    let baseSpecified = false;
    let frontendOnly = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--frontend") {
            if (frontendOnly) throw new Error("usage: [--frontend] [--base <commit>]");
            frontendOnly = true;
            continue;
        }
        if (arg === "--base") {
            const value = argv[i + 1];
            if (baseSpecified || !value) throw new Error("usage: [--frontend] [--base <commit>]");
            base = value;
            baseSpecified = true;
            i += 1;
            continue;
        }
        throw new Error("usage: [--frontend] [--base <commit>]");
    }
    return { base, frontendOnly };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    let options;
    let revision;
    try {
        options = parseStructureArgs();
        revision = await resolveCommit(options.base);
    } catch (error) {
        console.error(`structure: target selection failed: ${error.message}`);
        process.exit(1);
    }
    let frontendOk = true;
    let backendOk = true;
    try {
        if (existsSync("sincromisor-frontend/src")) {
            frontendOk = (await runFrontendStructureCheck(revision)).ok;
        }
        if (!options.frontendOnly) {
            backendOk = (await runBackendStructureCheck(revision)).ok;
        }
    } catch (error) {
        console.error(`structure: target selection failed: ${error.message}`);
        process.exit(1);
    }
    if (!frontendOk || !backendOk) process.exit(1);
}
