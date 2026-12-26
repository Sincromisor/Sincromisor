/** 通常検査と全量検査で共通の Markdown 対象を選定する。 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readMeta } from "./lib.mjs";

// .prettierignore の除外ディレクトリは探索段階でも省き、生成物や依存パッケージへの再帰を防ぐ。
const ignoredDirs = new Set([
	"node_modules",
	"dist",
	"coverage",
	".pytest_cache",
	".playwright-cli",
]);

function markdownFiles(dir, recursive = false) {
	if (!existsSync(dir)) return [];
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isFile() && entry.name.endsWith(".md")) files.push(path);
		if (!recursive || !entry.isDirectory() || ignoredDirs.has(entry.name))
			continue;
		if (path === join("sincromisor-server", "speech-translator", "vendor"))
			continue;
		files.push(...markdownFiles(path, true));
	}
	return files;
}

function changedTaskMarkdown() {
	const records = execFileSync(
		"git",
		["status", "--porcelain", "-z", "--untracked-files=all", "--", "tasks"],
		{
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		},
	).split("\0");
	const files = [];
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (!record) continue;
		const status = record.slice(0, 2);
		const path = record.slice(3);
		// porcelain -z の改名・コピーは移動先の次に旧パスが続く。旧パスは読み飛ばす。
		if (/[RC]/.test(status)) i++;
		if (path.endsWith(".md") && existsSync(path)) files.push(path);
	}
	return files;
}

/**
 * リポジトリルートを作業ディレクトリとして、Prettier に渡す相対パスを返す。
 * 通常時はメタデータだけで進行中タスクを判別し、完了済みディレクトリ内の探索を省く。
 * Git の作業ツリーとステージの差分を重ね、完了後の編集も検査する。
 */
export async function selectMarkdownFiles({ all = false } = {}) {
	const files = new Set(
		[
			...markdownFiles("."),
			...markdownFiles(".github", true),
			".agents/CUSTOMIZATIONS.md",
			".agents/skills/new-task/SKILL.md",
			".agents/skills/run-task/SKILL.md",
			// 外部スキル由来の参照資料を除き、保守対象の入口文書だけを検査する。
			".agents/skills/playwright-cli/SKILL.md",
			...markdownFiles(".claude/agents"),
			...markdownFiles(".claude/commands"),
		].filter(existsSync),
	);
	for (const dir of [
		"documents",
		"sincromisor-server",
		"sincromisor-frontend",
		"utils",
	]) {
		for (const path of markdownFiles(dir, true)) files.add(path);
	}
	const taskFiles = all
		? markdownFiles("tasks", true)
		: await activeTaskMarkdown();
	for (const path of taskFiles) files.add(path);
	return [...files].sort();
}

async function activeTaskMarkdown() {
	const files = markdownFiles("tasks");
	for (const entry of readdirSync("tasks", { withFileTypes: true })) {
		if (!entry.isDirectory() || ignoredDirs.has(entry.name)) continue;
		const index = join("tasks", entry.name, "index.md");
		if (existsSync(index)) files.push(index);
		files.push(...(await activeCategoryMarkdown(join("tasks", entry.name))));
	}
	files.push(...changedTaskMarkdown());
	return files;
}

// カテゴリ直下のメタデータだけを読み、進行中タスクに限って文書を再帰探索する。
async function activeCategoryMarkdown(category) {
	const files = [];
	for (const entry of readdirSync(category, { withFileTypes: true })) {
		if (!entry.isDirectory() || !entry.name.startsWith("task-")) continue;
		const dir = join(category, entry.name);
		const metaPath = join(dir, "meta.yaml");
		if (!existsSync(metaPath)) continue;
		const { status } = await readMeta(metaPath);
		if (status === "open" || status === "blocked")
			files.push(...markdownFiles(dir, true));
	}
	return files;
}
