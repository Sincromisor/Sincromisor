import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	collectKnownTaskIds,
	findEscapedNewline,
	validateCommitMessage,
} from "../checkCommitMessage.mjs";

const CHECK_SCRIPT = fileURLToPath(
	new URL("../checkCommitMessage.mjs", import.meta.url),
);

const VALID_SINGLE_PARAGRAPH = [
	"fix(rtc): 接続失敗時の再試行を修正",
	"",
	"一時的な切断から復旧できるよう再試行条件を修正した。",
	"",
	"Refs: task-260101000000-example",
].join("\n");

const VALID_MULTI_PARAGRAPH_WITH_AGENT = [
	"feat(tasks): リンク検査に見出しアンカー検証を追加",
	"",
	"文書分割や見出し改訂によるアンカー切れを検出できるようにした。",
	"",
	"- コードブロック内のリンク記述を検査対象から除外",
	"- GitHub互換の見出しアンカー実在検証と --check モードを追加",
	"",
	"Agent: Antigravity cli-2.35.1 (Gemini 4 Carbon)",
	"Refs: task-260101000000-example",
].join("\n");

describe("validateCommitMessage", () => {
	test("1段落の日本語本文とRefsフッターを許可する", () => {
		assert.deepEqual(validateCommitMessage(VALID_SINGLE_PARAGRAPH), []);
	});

	test("複数段落・箇条書き本文とAgentフッターを許可する", () => {
		assert.deepEqual(
			validateCommitMessage(VALID_MULTI_PARAGRAPH_WITH_AGENT),
			[],
		);
	});

	test("Agentフッターがない手動・他環境のコミットも許可する", () => {
		const manual = [
			"docs(docs): 設計索引のリンクを修正",
			"",
			"移動後のファイルパスに合わせて相対リンクを更新した。",
		].join("\n");
		assert.deepEqual(validateCommitMessage(manual), []);
	});

	test("空のAgentフッターを拒否する", () => {
		const emptyAgent = [
			"fix(rtc): 再試行を修正",
			"",
			"一時的な切断時の再試行条件を修正した。",
			"",
			"Agent:   ",
			"Refs: task-260101000000-example",
		].join("\n");
		assert.ok(
			validateCommitMessage(emptyAgent).includes(
				"Agentフッターにはエージェント名を指定してください。",
			),
		);
	});

	test("英語だけの件名と本文を拒否する", () => {
		const errors = validateCommitMessage(
			"fix(rtc): retry connection\n\nFix retry handling.",
		);
		assert.ok(errors.includes("件名の要約を日本語で書いてください。"));
		assert.ok(errors.includes("本文を日本語で書いてください。"));
	});

	test("英語の項目ラベルを拒否する", () => {
		assert.ok(
			validateCommitMessage(
				"fix(rtc): 再試行を修正\n\nWhy: 必要なため。",
			).includes(
				"Why/What/Verify/Riskなどの英語の項目ラベルを使わないでください。",
			),
		);
	});

	test("連続する空行を拒否する", () => {
		assert.ok(
			validateCommitMessage(
				"fix(rtc): 再試行を修正\n\n理由を書く。\n\n\n変更を書く。",
			).includes("空行は件名・段落・フッターの区切りに1行ずつ入れてください。"),
		);
	});

	test("本文とフッターの間の空行欠落を拒否する", () => {
		assert.ok(
			validateCommitMessage(
				"fix(rtc): 再試行を修正\n\n再試行条件を修正した。\nRefs: task-260101000000-example",
			).includes("本文とフッターの間に空行を1行入れてください。"),
		);
	});

	test("本文のないコミットを拒否する", () => {
		assert.ok(
			validateCommitMessage(
				"fix(rtc): 再試行を修正\n\nRefs: task-260101000000-example",
			).includes(
				"変更の理由と主な変更内容を含む日本語の本文を書いてください。",
			),
		);
		assert.ok(
			validateCommitMessage("fix(rtc): 再試行を修正").includes(
				"変更の理由と主な変更内容を含む日本語の本文を書いてください。",
			),
		);
	});

	test("フッターへ任意の英語項目を追加できない", () => {
		assert.ok(
			validateCommitMessage(`${VALID_SINGLE_PARAGRAPH}\nStatus: done`).includes(
				"フッターはRefs、Agent、BREAKING CHANGEまたはGit標準の署名項目だけにしてください。",
			),
		);
	});

	test("knownTaskIds 指定時は実在タスクと旧形式 TASK-... の複数指定を許可し、未存在の task-... を拒否する", () => {
		const knownTaskIds = new Set([
			"task-260101000000-example",
			"task-260101000001-other",
		]);
		assert.deepEqual(
			validateCommitMessage(VALID_SINGLE_PARAGRAPH, { knownTaskIds }),
			[],
		);

		const multiRefs = [
			"fix(rtc): 複数タスクの参照を確認",
			"",
			"関連タスクをまとめて解消したため複数IDを記録した。",
			"",
			"Agent: Claude Code (Claude Opus 4.6)",
			"Refs: task-260101000000-example, TASK-1006",
			"Refs: task-260101000001-other",
		].join("\n");
		assert.deepEqual(validateCommitMessage(multiRefs, { knownTaskIds }), []);

		const missingErrors = validateCommitMessage(
			VALID_SINGLE_PARAGRAPH.replace(
				"task-260101000000-example",
				"task-260101999999-missing",
			),
			{ knownTaskIds },
		);
		assert.ok(
			missingErrors.includes(
				"Refsに存在しないタスクIDが含まれています: task-260101999999-missing",
			),
		);
	});

	test("--file CLI 実行時に TASKS_ROOT 配下の実在タスクを照合する", () => {
		const tmp = mkdtempSync(join(tmpdir(), "check-commit-msg-"));
		try {
			const taskDir = join(tmp, "tasks", "chore", "task-260101000000-example");
			mkdirSync(taskDir, { recursive: true });
			writeFileSync(
				join(taskDir, "meta.yaml"),
				"id: task-260101000000-example\n",
			);
			assert.deepEqual(
				[...collectKnownTaskIds(join(tmp, "tasks"))],
				["task-260101000000-example"],
			);

			const msgFile = join(tmp, "COMMIT_EDITMSG");
			writeFileSync(msgFile, VALID_MULTI_PARAGRAPH_WITH_AGENT);
			const ok = spawnSync(
				process.execPath,
				[CHECK_SCRIPT, "--file", msgFile],
				{
					env: { ...process.env, TASKS_ROOT: join(tmp, "tasks") },
					encoding: "utf8",
				},
			);
			assert.equal(ok.status, 0, ok.stderr);

			writeFileSync(
				msgFile,
				VALID_MULTI_PARAGRAPH_WITH_AGENT.replace(
					"task-260101000000-example",
					"task-260101000000-typo",
				),
			);
			const ng = spawnSync(
				process.execPath,
				[CHECK_SCRIPT, "--file", msgFile],
				{
					env: { ...process.env, TASKS_ROOT: join(tmp, "tasks") },
					encoding: "utf8",
				},
			);
			assert.equal(ng.status, 1);
			assert.ok(ng.stderr.includes("task-260101000000-typo"));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("findEscapedNewline", () => {
	test("構造用に埋め込まれたエスケープ改行を検出する", () => {
		assert.equal(
			findEscapedNewline("fix(rtc): 再試行を修正\\n\\nRefs: task-1"),
			"\\n\\n",
		);
		assert.equal(
			findEscapedNewline("fix(rtc): 再試行を修正\\nAgent: Codex"),
			"\\n",
		);
	});

	test("本文中の正当な文字列表現は誤検出しない", () => {
		assert.equal(
			findEscapedNewline("パーサーは例中の文字列\\nを受理する。"),
			null,
		);
	});
});
