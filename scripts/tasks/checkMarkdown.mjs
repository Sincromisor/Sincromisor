#!/usr/bin/env node
/** package.json の Markdown 検査・整形を実行する。対象選定は markdownFiles.mjs に集約する。 */
import { spawnSync } from "node:child_process";
import { selectMarkdownFiles } from "./markdownFiles.mjs";

const args = process.argv.slice(2);
const mode = args.includes("--write") ? "--write" : "--check";
const files = await selectMarkdownFiles({ all: args.includes("--all") });
console.log(`Markdown 対象: ${files.length} 件`);

// 全量検査でも OS のコマンドライン長制限に達しないよう、パスのバイト数で分割する。
// 各バッチの失敗を集約し、後続バッチも検査・整形する。
const limit = process.platform === "win32" ? 24000 : 96000;
let batch = [];
let bytes = 0;
function runBatch(paths) {
	const result = spawnSync(
		process.execPath,
		[
			"node_modules/prettier/bin/prettier.cjs",
			"--config",
			".prettierrc.json",
			"--ignore-path",
			".prettierignore",
			mode,
			"--",
			...paths,
		],
		{ stdio: "inherit" },
	);
	if (result.error) throw result.error;
	if (result.status !== 0) process.exitCode = 1;
}
for (const file of files) {
	const size = Buffer.byteLength(file) + 3;
	if (bytes + size > limit && batch.length > 0) {
		runBatch(batch);
		batch = [];
		bytes = 0;
	}
	batch.push(file);
	bytes += size;
}
if (batch.length > 0) runBatch(batch);
