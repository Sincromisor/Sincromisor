#!/usr/bin/env node
/**
 * タスク・ドキュメント配下の Markdown にある相対リンクと見出しアンカーを検査・修復する。
 *
 *   node scripts/tasks/fixLinks.mjs            # ドライラン（修正候補とアンカー不整合を表示、exit 0）
 *   node scripts/tasks/fixLinks.mjs --check    # 検査モード（不整合が 1 件でもあれば exit 1、書き込まない）
 *   node scripts/tasks/fixLinks.mjs --apply    # パスずれを実適用（未解決ファイルやアンカー欠落が残れば exit 1）
 *
 * スキャン対象は `TASKS_DOCS_DIRS`（既定 `tasks`、カンマ区切りで `tasks,documents,.agents,.claude` 等を指定可）。
 * フェンスコードブロック（``` / ~~~）内の記述はリンク変換・検査の対象外とする。
 */

import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { TASKS_ROOT } from "./lib.mjs";

const SCAN_DIRS = (process.env.TASKS_DOCS_DIRS ?? TASKS_ROOT)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const EXCLUDE = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    "coverage",
    ".next",
    ".venv",
    "venv",
    "__pycache__",
    "target",
    "vendor",
    ...(process.env.TASKS_FIXLINKS_EXCLUDE ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
];

/**
 * GitHub Flavored Markdown 互換の規則で見出し文字列をアンカースラッグへ変換する純粋関数。
 *
 * インラインリンク表示文字列の抽出、装飾記号の除去、句読点・中黒・括弧等の除去、空白のハイフン化を行う。
 * @param {string} headingText
 * @returns {string}
 */
export function slugifyHeading(headingText) {
    return headingText
        .trim()
        .replace(/\s+#+\s*$/, "")
        .toLowerCase()
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        // コード内と単語中の下線は識別子の一部として残し、強調の対だけを外す。
        .replace(
            /`[^`]*`|(?<![\p{L}\p{N}_])(_{1,2})(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu,
            (match, _delimiter, content) => content ?? match,
        )
        .replace(/[^\p{L}\p{N}_\s-]/gu, "")
        .replace(/\s/g, "-");
}

/**
 * Markdown 本文から有効な見出しアンカー（重複見出しの `-1`, `-2` 連番および明示 `<a id>` を含む）を抽出する純粋関数。
 *
 * フェンスコードブロック内の `#` 行は見出しとして扱わない。
 * @param {string} markdown
 * @returns {Set<string>}
 */
export function extractHeadingAnchors(markdown) {
    const counts = new Map();
    const anchors = new Set();
    let fenceMarker = null;

    for (const line of markdown.split("\n")) {
        const trimmed = line.trim();
        const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
        if (fenceMatch) {
            const char = fenceMatch[1][0];
            if (fenceMarker === null) {
                fenceMarker = char;
            } else if (fenceMarker === char) {
                fenceMarker = null;
            }
            continue;
        }
        if (fenceMarker !== null) continue;

        for (const idMatch of line.matchAll(/<a\s+(?:id|name)=["']([^"']+)["']/gi)) {
            anchors.add(idMatch[1]);
        }

        const headingMatch = line.match(/^#{1,6}\s+(.+?)\s*$/);
        if (!headingMatch) continue;
        const base = slugifyHeading(headingMatch[1]);
        if (!base) continue;
        const seen = counts.get(base) ?? 0;
        counts.set(base, seen + 1);
        anchors.add(seen === 0 ? base : `${base}-${seen}`);
    }
    return anchors;
}

/** リポジトリ全体の .md を再帰収集する（EXCLUDE 配下は除外）。 */
async function collectMd(dir, repoRoot, out, byBasename) {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const e of entries) {
        if (e.isDirectory()) {
            if (EXCLUDE.includes(e.name)) continue;
            await collectMd(join(dir, e.name), repoRoot, out, byBasename);
        } else if (e.isFile() && e.name.endsWith(".md")) {
            const rel = relative(repoRoot, join(dir, e.name)).split("\\").join("/");
            out.push(rel);
            const arr = byBasename.get(e.name) ?? [];
            arr.push(rel);
            byBasename.set(e.name, arr);
        }
    }
}

function resolveTarget(tail, idx, taskById) {
    if (idx.all.includes(tail)) return { target: tail, how: "exact" };

    const suffix = idx.all.filter((p) => p.endsWith(`/${tail}`));
    if (suffix.length === 1) return { target: suffix[0], how: "suffix" };

    const base = basename(tail);
    const stemM = base.match(/^(?:TASK-|task-)(.+?)\.md$/i);
    if (stemM) {
        const id = `task-${stemM[1]}`;
        const t = taskById.get(id);
        if (t) return { target: t, how: "stem→task" };
    }

    const byName = idx.byBasename.get(base) ?? [];
    if (byName.length === 1) return { target: byName[0], how: "basename" };
    if (suffix.length > 1) return { target: null, how: `ambiguous(suffix×${suffix.length})` };
    if (byName.length > 1) return { target: null, how: `ambiguous(basename×${byName.length})` };
    return { target: null, how: "not-found" };
}

/** あるディレクトリ配下の .md を再帰列挙（スキャン側）。 */
async function listMdUnder(dir, out) {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const e of entries) {
        if (e.isDirectory()) {
            if (EXCLUDE.includes(e.name)) continue;
            await listMdUnder(join(dir, e.name), out);
        } else if (e.isFile() && e.name.endsWith(".md")) {
            out.push(join(dir, e.name));
        }
    }
}

function decodeSafe(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

async function main() {
    const args = process.argv.slice(2);
    const apply = args.includes("--apply");
    const check = args.includes("--check");
    if (apply && check) {
        console.error("エラー: --apply と --check は同時に指定できません。");
        process.exit(1);
    }

    const repoRoot = process.cwd();
    const all = [];
    const byBasename = new Map();
    await collectMd(repoRoot, repoRoot, all, byBasename);
    const idx = { all, byBasename };

    const taskById = new Map();
    for (const rel of all) {
        const m = rel.match(/(?:^|\/)(task-[^/]+)\/task\.md$/);
        if (m) taskById.set(m[1], rel);
    }

    /** @type {Map<string, Set<string>>} */
    const anchorCache = new Map();
    const getAnchors = async (absPath) => {
        const cached = anchorCache.get(absPath);
        if (cached) return cached;
        const parsed = extractHeadingAnchors(await readFile(absPath, "utf8"));
        anchorCache.set(absPath, parsed);
        return parsed;
    };

    const fixes = [];
    const unresolved = [];
    const missingAnchors = [];
    const fileEdits = new Map();

    const scanFiles = [];
    for (const d of SCAN_DIRS) await listMdUnder(d, scanFiles);

    for (const rel of scanFiles) {
        const fileAbs = resolve(rel);
        const fileDir = dirname(fileAbs);
        const content = await readFile(rel, "utf8");
        anchorCache.set(fileAbs, extractHeadingAnchors(content));
        let touched = false;
        let fenceMarker = null;

        const outLines = [];
        for (const line of content.split("\n")) {
            const trimmedLine = line.trim();
            const fenceMatch = trimmedLine.match(/^(`{3,}|~{3,})/);
            if (fenceMatch) {
                const char = fenceMatch[1][0];
                if (fenceMarker === null) fenceMarker = char;
                else if (fenceMarker === char) fenceMarker = null;
                outLines.push(line);
                continue;
            }
            if (fenceMarker !== null) {
                outLines.push(line);
                continue;
            }

            // インラインコード（`...`）内のリンク例はスキップし、通常の Markdown リンクだけを検査・修復する。
            const segments = line.split(/(`+[^`]*`+)/g);
            for (let i = 0; i < segments.length; i += 2) {
                const pendingAnchorChecks = [];
                segments[i] = segments[i].replace(/\]\(([^)]+)\)/g, (full, inner) => {
                    const trimmed = inner.trim();
                    const sp = trimmed.search(/\s/);
                    const pathPart = sp === -1 ? trimmed : trimmed.slice(0, sp);
                    const titlePart = sp === -1 ? "" : trimmed.slice(sp);
                    if (/^([a-z]+:|\/)/i.test(pathPart)) return full;

                    // 同一ファイル内の見出しアンカー（#...）
                    if (pathPart.startsWith("#")) {
                        const anchorName = decodeSafe(pathPart.slice(1));
                        if (anchorName) {
                            pendingAnchorChecks.push({ targetAbs: fileAbs, link: pathPart, anchorName });
                        }
                        return full;
                    }

                    const h = pathPart.indexOf("#");
                    const filePart = h === -1 ? pathPart : pathPart.slice(0, h);
                    const anchor = h === -1 ? "" : pathPart.slice(h);
                    const anchorName = h === -1 ? "" : decodeSafe(anchor.slice(1));
                    if (!filePart.endsWith(".md")) return full;

                    const targetAbs = resolve(fileDir, decodeSafe(filePart));
                    if (existsSync(targetAbs)) {
                        if (anchorName) {
                            pendingAnchorChecks.push({ targetAbs, link: pathPart, anchorName });
                        }
                        return full;
                    }

                    const tail = filePart.replace(/^(\.\.?\/)+/, "");
                    const res = resolveTarget(tail, idx, taskById);
                    if (!res.target) {
                        unresolved.push({ file: rel, link: pathPart, how: res.how });
                        return full;
                    }
                    const resolvedAbs = resolve(res.target);
                    if (anchorName) {
                        pendingAnchorChecks.push({ targetAbs: resolvedAbs, link: pathPart, anchorName });
                    }
                    let newRel = relative(fileDir, resolvedAbs).split("\\").join("/");
                    if (!newRel.startsWith(".")) newRel = `./${newRel}`;
                    const to = `](${newRel}${anchor}${titlePart})`;
                    if (to !== full) {
                        fixes.push({ file: rel, from: full, to, how: res.how });
                        touched = true;
                    }
                    return to;
                });

                for (const chk of pendingAnchorChecks) {
                    const validAnchors = await getAnchors(chk.targetAbs);
                    if (!validAnchors.has(chk.anchorName)) {
                        missingAnchors.push({
                            file: rel,
                            link: chk.link,
                            anchor: chk.anchorName,
                        });
                    }
                }
            }
            outLines.push(segments.join(""));
        }

        if (touched) fileEdits.set(rel, outLines.join("\n"));
    }

    const modeLabel = apply ? "APPLY" : check ? "CHECK" : "DRY-RUN";
    console.log(`\n=== Markdown リンク・アンカー検査 [${modeLabel}] ===`);
    console.log(`スキャン対象: ${SCAN_DIRS.join(", ")}\n`);
    console.log(`■ パス修正候補: ${fixes.length} 件 / ${fileEdits.size} ファイル`);
    const byHow = new Map();
    for (const f of fixes) byHow.set(f.how, (byHow.get(f.how) ?? 0) + 1);
    if (fixes.length) {
        console.log(
            `  解決手段別: ${[...byHow.entries()].map(([k, v]) => `${k}=${v}`).join(", ")}`,
        );
    }
    for (const f of fixes) console.log(`  ${f.file}\n    [${f.how}] ${f.from}  →  ${f.to}`);

    if (unresolved.length) {
        console.log(`\n■ 未解決ファイルリンク: ${unresolved.length} 件（要手動確認）`);
        for (const u of unresolved) console.log(`  ${u.file}\n    [${u.how}] ${u.link}`);
    }

    if (missingAnchors.length) {
        console.log(`\n■ 未解決見出しアンカー: ${missingAnchors.length} 件（要手動確認）`);
        for (const a of missingAnchors) {
            console.log(`  ${a.file}\n    [missing-anchor] ${a.link} (#${a.anchor})`);
        }
    }

    if (check) {
        const totalIssues = fixes.length + unresolved.length + missingAnchors.length;
        if (totalIssues > 0) {
            console.error(`\n検査失敗: ${totalIssues} 件のリンクまたは見出しアンカー不整合があります。`);
            process.exit(1);
        }
        console.log("\n検査OK: 壊れリンク・未解決アンカーはありません。");
        return;
    }

    if (!apply) {
        console.log("\nドライラン完了。問題なければ --apply で適用（合否判定は --check）。");
        return;
    }

    for (const [path, content] of fileEdits) await writeFile(path, content, "utf8");
    console.log(`\n適用完了: ${fileEdits.size} ファイルを修正。`);
    if (unresolved.length > 0 || missingAnchors.length > 0) {
        console.error("エラー: 自動修復できない未解決リンクまたは見出しアンカーが残っています。");
        process.exit(1);
    }
}

if (import.meta.main) {
    await main();
}
