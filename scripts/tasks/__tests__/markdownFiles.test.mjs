import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

test("通常検査は進行中と変更済みのタスクを選び、全量検査は完了済みも選ぶ", () => {
	const root = mkdtempSync(join(tmpdir(), "sincromisor-markdown-"));
	const put = (path, content) => {
		const target = join(root, path);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	};
	const run = (script, args) =>
		spawnSync(process.execPath, [script, ...args], {
			cwd: root,
			env: { ...process.env, PATH: root + ":" + process.env.PATH },
			encoding: "utf8",
		});
	try {
		const base = "tasks/backend";
		const task = (name, status) => {
			put(`${base}/task-${name}/meta.yaml`, `status: ${status}\n`);
			put(`${base}/task-${name}/task.md`, "#  見出し\n");
		};
		task("open", "open");
		task("blocked", "blocked");
		task("changed", "done");
		task("clean", "done");
		put(`${base}/task-open/artifacts/nested.md`, "# 見出し\n");
		put(`${base}/task-clean/new file.md`, "# 見出し\n");
		put(`${base}/index.md`, "# 索引\n");
		put("tasks/README.md", "# 説明\n");
		put("documents/README.md", "# 説明\n");
		put(".github/copilot-instructions.md", "# 指示書\n");
		put(".agents/skills/playwright-cli/SKILL.md", "# スキル\n");
		put(
			".agents/skills/playwright-cli/references/playwright-tests.md",
			"#  参照資料\n",
		);
		put("documents/node_modules/excluded.md", "#  除外\n");
		put("sincromisor-server/speech-translator/vendor/excluded.md", "#  除外\n");
		// Git の NUL 区切り出力を再現し、実リポジトリのステージや履歴に触れずに検証する。
		const status =
			[
				` M ${base}/task-changed/task.md`,
				`?? ${base}/task-clean/new file.md`,
				` D ${base}/task-clean/deleted.md`,
				`R  ${base}/task-clean/new file.md`,
				`${base}/task-clean/task.md`,
			].join("\\0") + "\\0";
		put("git", `#!/bin/sh\nprintf '%b' '${status}'\n`);
		// 実行可能な Git スタブを作る。
		const chmod = spawnSync("chmod", ["+x", join(root, "git")]);
		assert.equal(chmod.status, 0);

		const module = new URL("../markdownFiles.mjs", import.meta.url).href;
		const select = (all) => {
			const result = run("--input-type=module", [
				"-e",
				`import {selectMarkdownFiles} from '${module}'; console.log(JSON.stringify(await selectMarkdownFiles({all:${all}})))`,
			]);
			assert.equal(result.status, 0, result.stderr);
			return JSON.parse(result.stdout);
		};
		const normal = select(false);
		for (const path of [
			"tasks/README.md",
			"documents/README.md",
			`${base}/index.md`,
			`${base}/task-open/task.md`,
			`${base}/task-open/artifacts/nested.md`,
			`${base}/task-blocked/task.md`,
			`${base}/task-changed/task.md`,
			`${base}/task-clean/new file.md`,
		])
			assert.ok(normal.includes(path), path);
		assert.ok(!normal.includes(`${base}/task-clean/task.md`));
		assert.ok(
			!normal.some(
				(path) => path.includes("excluded") || path.includes("deleted"),
			),
		);
		const all = select(true);
		for (const files of [normal, all]) {
			assert.ok(files.includes(".github/copilot-instructions.md"));
			assert.ok(files.includes(".agents/skills/playwright-cli/SKILL.md"));
			assert.ok(
				!files.some((path) =>
					path.startsWith(".agents/skills/playwright-cli/references/"),
				),
			);
		}
		assert.ok(all.includes(`${base}/task-clean/task.md`));
		assert.ok(!all.some((path) => path.includes("excluded")));

		// 実際の Prettier 呼び出しでも選定結果が反映されることを確認する。
		symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
		put(".prettierrc.json", "{}");
		put(".prettierignore", "");
		const script = new URL("../checkMarkdown.mjs", import.meta.url).pathname;
		const malformed = run(script, ["--check"]);
		assert.equal(malformed.status, 1, malformed.stderr);
		for (const name of ["open", "blocked", "changed"]) {
			assert.ok(
				malformed.stderr.includes(`task-${name}/task.md`),
				malformed.stderr,
			);
			put(`${base}/task-${name}/task.md`, "# 見出し\n");
		}
		assert.ok(!malformed.stderr.includes("task-clean/task.md"));
		assert.equal(run(script, ["--check"]).status, 0);
		const full = run(script, ["--check", "--all"]);
		assert.equal(full.status, 1);
		assert.ok(full.stderr.includes("task-clean/task.md"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
