/**
 * 変更ファイルに対する構造検査（行数上限・例外ファイルの肥大抑止・禁止ファイル名検査）の共通基盤。
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// 責務名ではなく寄せ集めを示す新規ファイル名（helpers / utils / common）を検出する。
const SNAKE_OR_BARE_CATCH_ALL = /(?:^|[_-])(?:helpers?|utils?|common)\.(?:tsx?|py|go)$/i;
const CAMEL_CATCH_ALL = /(?:Helper|Helpers|Util|Utils|Common)\.(?:tsx?|py|go)$/;

export function toRepoPath(path) {
    return path.split(sep).join("/");
}

/** 比較元は単一コミットに限定し、引数の誤りを検査成功として扱わない。 */
export function readBaseRevision(argv = process.argv.slice(2)) {
    if (argv.length === 0) return "HEAD";
    if (argv.length === 2 && argv[0] === "--base" && argv[1].length > 0) return argv[1];
    throw new Error("usage: [--base <commit>]");
}

/** 比較元コミットを完全な SHA へ解決する。 */
export async function resolveCommit(base) {
    const { stdout } = await execFileAsync("git", [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${base}^{commit}`,
    ]);
    return stdout.trim();
}

/** 比較元からステージ・未ステージ・未追跡（Git除外を除く）の変更ファイル一覧を返す。 */
export async function readChangedFiles(revision, rootPath) {
    const diffArgs = ["--name-only", "-z", "--no-renames"];
    const results = await Promise.all([
        execFileAsync("git", ["diff", "--cached", ...diffArgs, revision, "--", rootPath]),
        execFileAsync("git", ["diff", ...diffArgs, "--", rootPath]),
        execFileAsync("git", [
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            rootPath,
        ]),
    ]);
    return [...new Set(results.flatMap(({ stdout }) => stdout.split("\0")))]
        .filter((path) => path.length > 0 && existsSync(path))
        .sort((a, b) => a.localeCompare(b));
}

/** 比較元コミット時点のファイル内容を返す。比較元に存在しない新規ファイルは null を返す。 */
export async function readFileAtRevision(revision, repoPath) {
    try {
        const { stdout } = await execFileAsync(
            "git",
            ["show", `${revision}:${repoPath}`],
            { maxBuffer: 10 * 1024 * 1024 },
        );
        return stdout;
    } catch {
        return null;
    }
}

/** コメント・import・空行を含む物理行数を数える。末尾改行だけでは行を増やさない。 */
export function countPhysicalLines(content) {
    if (content.length === 0) return 0;
    let lineCount = content.endsWith("\n") ? 0 : 1;
    for (const char of content) {
        if (char === "\n") lineCount++;
    }
    return lineCount;
}

/** Python / Go の空行・コメント・import/package 宣言を除いたコード行数を数える。 */
export function countBackendCodeLines(content, lang) {
    const lines = content.split(/\r?\n/);
    let count = 0;
    let inPyTriple = null;
    let inGoBlockComment = false;
    let inGoImportBlock = false;
    let inPyImportParen = false;

    for (const raw of lines) {
        const s = raw.trim();
        if (s.length === 0) continue;

        if (lang === "py") {
            if (inPyTriple) {
                if (s.includes(inPyTriple)) inPyTriple = null;
                continue;
            }
            if (inPyImportParen) {
                if (s.includes(")")) inPyImportParen = false;
                continue;
            }
            if (s.startsWith("#")) continue;
            if (s.startsWith('"""') || s.startsWith("'''")) {
                const quote = s.slice(0, 3);
                const rest = s.slice(3);
                if (!rest.includes(quote)) inPyTriple = quote;
                continue;
            }
            if (s.startsWith("import ") || s.startsWith("from ")) {
                if (s.includes("(") && !s.includes(")")) inPyImportParen = true;
                continue;
            }
            count += 1;
            continue;
        }

        if (inGoBlockComment) {
            if (s.includes("*/")) inGoBlockComment = false;
            continue;
        }
        if (inGoImportBlock) {
            if (s === ")" || s.startsWith(")")) inGoImportBlock = false;
            continue;
        }
        if (s.startsWith("//")) continue;
        if (s.startsWith("/*")) {
            if (!s.includes("*/")) inGoBlockComment = true;
            continue;
        }
        if (s.startsWith("package ")) continue;
        if (s === "import (" || s.startsWith("import (")) {
            if (!s.includes(")")) inGoImportBlock = true;
            continue;
        }
        if (s.startsWith("import ")) continue;
        count += 1;
    }
    return count;
}

/** 新規ファイル名が禁止された寄せ集め名（*Helpers / *Utils / *Common）に該当するか判定する。 */
export function isForbiddenCatchAllFilename(repoPath) {
    const base = repoPath.split("/").pop() ?? "";
    return SNAKE_OR_BARE_CATCH_ALL.test(base) || CAMEL_CATCH_ALL.test(base);
}
