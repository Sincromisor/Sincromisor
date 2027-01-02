/** npm run help の掲載内容が package.json の scripts と過不足なく一致することを検証する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { formatHelp, HELP_SECTIONS, IGNORED_SCRIPTS } from "../help.mjs";

test("help のコマンド一覧は package.json の scripts と1対1で一致する", () => {
	const { scripts } = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
	const expected = Object.keys(scripts)
		.filter((name) => !IGNORED_SCRIPTS.has(name))
		.sort();

	const listed = HELP_SECTIONS.flatMap((section) =>
		section.commands.map(([name]) => name),
	);
	// 重複登録も検知するため集合化前の件数を比較する。
	assert.equal(
		new Set(listed).size,
		listed.length,
		"HELP_SECTIONS に重複したコマンド名があります",
	);
	assert.deepEqual([...listed].sort(), expected);
});

test("formatHelp はキーワード絞り込みと未一致メッセージに対応する", () => {
	const images = formatHelp("images");
	assert.match(images, /images:build:local/);
	assert.doesNotMatch(images, /tasks:new/);

	const missing = formatHelp("nonexistent-command-keyword");
	assert.match(missing, /該当するコマンドがありません/);
});

test("help CLI を直接実行するとカテゴリ見出しと主要コマンドを出力する", () => {
	const stdout = execFileSync(process.execPath, [resolve("scripts/help.mjs")], {
		encoding: "utf8",
	});
	assert.match(stdout, /■ フロントエンド開発/);
	assert.match(stdout, /images:build:local/);
	assert.match(stdout, /browser:test/);
});
