import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateCommitMessage } from "../checkCommitMessage.mjs";
import {
	applyAgentTrailer,
	detectAgentFromEnv,
} from "../prepareCommitMessage.mjs";

const PREPARE_SCRIPT = fileURLToPath(
	new URL("../prepareCommitMessage.mjs", import.meta.url),
);

describe("detectAgentFromEnv", () => {
	test("手動環境（該当環境変数なし）では null を返す", () => {
		assert.equal(detectAgentFromEnv({}), null);
		assert.equal(detectAgentFromEnv({ PATH: "/usr/bin" }), null);
	});

	test("Antigravity 環境変数を検出し安全なバージョンだけを取り出す", () => {
		assert.deepEqual(
			detectAgentFromEnv({
				ANTIGRAVITY_AGENT: "1",
				ANTIGRAVITY_LS_VERSION: "cli-2.35.1",
			}),
			{ name: "Antigravity", version: "cli-2.35.1" },
		);
		assert.deepEqual(
			detectAgentFromEnv({
				ANTIGRAVITY_AGENT: "1",
				ANTIGRAVITY_LS_VERSION: "invalid version with spaces",
			}),
			{ name: "Antigravity", version: null },
		);
	});

	test("Claude Code と Codex の環境変数を検出する", () => {
		assert.deepEqual(detectAgentFromEnv({ CLAUDECODE: "1" }), {
			name: "Claude Code",
			version: null,
		});
		assert.deepEqual(
			detectAgentFromEnv({
				CODEX_SANDBOX: "workspace-write",
				CODEX_VERSION: "0.139.0",
			}),
			{ name: "Codex", version: "0.139.0" },
		);
	});

	test("GIT_NO_AGENT_TRAILER=1 指定時は自動付与を抑止する", () => {
		assert.equal(
			detectAgentFromEnv({
				GIT_NO_AGENT_TRAILER: "1",
				ANTIGRAVITY_AGENT: "1",
				ANTIGRAVITY_LS_VERSION: "cli-2.35.1",
			}),
			null,
		);
	});
});

describe("applyAgentTrailer", () => {
	const antigravity = { name: "Antigravity", version: "cli-2.35.1" };

	test("バージョン未記載の Agent 行にバージョンを補完しモデル表記を維持する", () => {
		const input = [
			"feat(tasks): コミット規約を更新",
			"",
			"本文の段落分けとAgentフッターを導入した。",
			"",
			"Agent: Antigravity (Gemini 4 Carbon)",
			"Refs: task-260101000000-example",
			"",
		].join("\n");

		const out = applyAgentTrailer(input, antigravity);
		assert.ok(
			out.includes("Agent: Antigravity cli-2.35.1 (Gemini 4 Carbon)\nRefs:"),
		);
		assert.deepEqual(validateCommitMessage(out), []);
		// 再実行しても二重にバージョンが付かない（冪等性）
		assert.equal(applyAgentTrailer(out, antigravity), out);
	});

	test("Agent 行がない場合は既存 Refs フッターの直前へ挿入する", () => {
		const input = [
			"chore(tasks): task-260101000000-exampleをPASSとして完了",
			"",
			"タスクの最終判定をPASS（試行1回）として記録し、成果物を同期した。",
			"",
			"Refs: task-260101000000-example",
			"",
		].join("\n");

		const out = applyAgentTrailer(input, antigravity);
		assert.equal(
			out,
			[
				"chore(tasks): task-260101000000-exampleをPASSとして完了",
				"",
				"タスクの最終判定をPASS（試行1回）として記録し、成果物を同期した。",
				"",
				"Agent: Antigravity cli-2.35.1",
				"Refs: task-260101000000-example",
				"",
			].join("\n"),
		);
		assert.deepEqual(validateCommitMessage(out), []);
	});

	test("フッターがないコミットでは末尾コメント行の手前にフッター段落を追加する", () => {
		const input = [
			"chore(tasks): タスク索引を更新",
			"",
			"タスクの状態変更を一覧へ反映するため、ルートと全カテゴリの生成索引を更新した。",
			"",
			"# Please enter the commit message for your changes.",
			"# Lines starting with '#' will be ignored.",
			"",
		].join("\n");

		const out = applyAgentTrailer(input, antigravity);
		assert.equal(
			out,
			[
				"chore(tasks): タスク索引を更新",
				"",
				"タスクの状態変更を一覧へ反映するため、ルートと全カテゴリの生成索引を更新した。",
				"",
				"Agent: Antigravity cli-2.35.1",
				"",
				"# Please enter the commit message for your changes.",
				"# Lines starting with '#' will be ignored.",
				"",
			].join("\n"),
		);
		assert.deepEqual(validateCommitMessage(out), []);
	});

	test("手動環境（agent=null）、マージ・スカッシュ、未記入テンプレートは変更しない", () => {
		const msg = "fix(rtc): 再試行を修正\n\n再試行条件を修正した。\n";
		assert.equal(applyAgentTrailer(msg, null), msg);
		assert.equal(applyAgentTrailer(msg, antigravity, "merge"), msg);
		assert.equal(applyAgentTrailer(msg, antigravity, "squash"), msg);
		const emptyTemplate = "\n# Please enter the commit message\n";
		assert.equal(applyAgentTrailer(emptyTemplate, antigravity), emptyTemplate);
	});

	test("CLI 実行でファイルを直接補完できる", () => {
		const tmp = mkdtempSync(join(tmpdir(), "prepare-commit-msg-"));
		try {
			const msgFile = join(tmp, "COMMIT_EDITMSG");
			writeFileSync(
				msgFile,
				"feat(tasks): 規約を整理\n\n本文を記載した。\n\nAgent: Antigravity (Gemini 4 Carbon)\n",
			);
			const res = spawnSync(
				process.execPath,
				[PREPARE_SCRIPT, msgFile, "message"],
				{
					env: {
						PATH: process.env.PATH,
						ANTIGRAVITY_AGENT: "1",
						ANTIGRAVITY_LS_VERSION: "cli-2.35.1",
					},
					encoding: "utf8",
				},
			);
			assert.equal(res.status, 0, res.stderr);
			const updated = readFileSync(msgFile, "utf8");
			assert.ok(
				updated.includes("Agent: Antigravity cli-2.35.1 (Gemini 4 Carbon)"),
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});
