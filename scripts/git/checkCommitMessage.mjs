import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const JAPANESE_TEXT = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const SUBJECT = /^[a-z]+(?:\([^)]+\))?!?: (.+)$/;
const ENGLISH_SECTION = /^(?:Why|What|Verify|Risk|Verdict|Attempts):/im;
const FOOTER = /^(?:Refs|Agent|BREAKING CHANGE|Co-authored-by|Signed-off-by):/;

/**
 * タスクルート配下に実在する正規タスクID（`task-...`）の集合を返す。
 *
 * `commit-msg` フック（`--file` 指定時）で `Refs:` フッターの誤記を検出するために使う。
 * `meta.yaml` を持つ `task-*` ディレクトリを実在タスクとみなす。
 *
 * @param {string} [tasksRoot]
 * @returns {Set<string>}
 */
export function collectKnownTaskIds(
	tasksRoot = process.env.TASKS_ROOT ?? "tasks",
) {
	const ids = new Set();
	if (!existsSync(tasksRoot)) return ids;
	for (const catEntry of readdirSync(tasksRoot, { withFileTypes: true })) {
		if (!catEntry.isDirectory()) continue;
		const catDir = join(tasksRoot, catEntry.name);
		for (const taskEntry of readdirSync(catDir, { withFileTypes: true })) {
			if (!taskEntry.isDirectory() || !taskEntry.name.startsWith("task-"))
				continue;
			if (existsSync(join(catDir, taskEntry.name, "meta.yaml"))) {
				ids.add(taskEntry.name);
			}
		}
	}
	return ids;
}

/**
 * Gitが展開しない、構造用として埋め込まれた文字列 `\\n` を返す。
 * コード例に現れる単独の `\\n` は拒否せず、段落や項目の代用にした場合だけを対象にする。
 * @param {string} message
 * @returns {string|null}
 */
export function findEscapedNewline(message) {
	const match = message.match(
		/\\n(?:\\n|(?=Why:|What:|Verify:|Risk:|Verdict:|Attempts:|Refs:|Agent:|- ))/,
	);
	return match?.[0] ?? null;
}

/**
 * `Refs:` フッター行からタスク参照を抽出し、必要に応じて実在確認を行う。
 *
 * 過去リビジョン検査では別ブランチや削除済みタスクへの参照を壊さないよう `knownTaskIds` を省略可能とし、
 * コミット作成時（`--file`）など `knownTaskIds` が渡された場合のみ正規タスクIDの実在を検証する。
 * 旧形式の `TASK-...` は互換参照として常に許可する。
 *
 * @param {string[]} footerLines
 * @param {Iterable<string>} [knownTaskIds]
 * @param {string[]} errors
 */
function validateRefsFooters(footerLines, knownTaskIds, errors) {
	const known =
		knownTaskIds == null
			? null
			: knownTaskIds instanceof Set
				? knownTaskIds
				: new Set(knownTaskIds);

	for (const line of footerLines) {
		if (!line.startsWith("Refs:")) continue;
		const tokens = line
			.slice("Refs:".length)
			.trim()
			.split(/[\s,]+/)
			.filter(Boolean);
		if (tokens.length === 0) {
			errors.push("Refsフッターには参照先のタスクIDを指定してください。");
			continue;
		}
		if (!known) continue;
		for (const token of tokens) {
			if (token.startsWith("TASK-")) continue;
			if (token.startsWith("task-")) {
				if (!known.has(token)) {
					errors.push(`Refsに存在しないタスクIDが含まれています: ${token}`);
				}
			} else {
				errors.push(
					`Refsには正規タスクID（task-...）または旧形式（TASK-...）を指定してください: ${token}`,
				);
			}
		}
	}
}

/**
 * `Agent:` フッター行が指定されている場合に、値が空でないことを検証する。
 *
 * 手動コミットや多様なハーネス（Antigravity / Claude Code / Codex 等）での運用を妨げないよう、
 * `Agent:` フッター自体の有無やハーネス名の語彙は固定せず、空値の誤記だけを拒否する。
 *
 * @param {string[]} footerLines
 * @param {string[]} errors
 */
function validateAgentFooters(footerLines, errors) {
	for (const line of footerLines) {
		if (!line.startsWith("Agent:")) continue;
		const value = line.slice("Agent:".length).trim();
		if (!value) {
			errors.push("Agentフッターにはエージェント名を指定してください。");
		}
	}
}

/**
 * コミットメッセージをプロジェクト規約に照らして検査する。
 *
 * コメント行（`#` 始まり）はGitによる編集用の補助情報なので除外する。
 * 本文は段落分けや箇条書き（`- `）を許可し、件名・段落・フッター間の空行区切り、
 * 日本語による記述、および許可されたトレーラー形式だけを検証する。
 *
 * @param {string} message
 * @param {{ knownTaskIds?: Iterable<string> }} [options]
 * @returns {string[]}
 */
export function validateCommitMessage(message, options = {}) {
	const cleaned = message
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.filter((line) => !line.startsWith("#"))
		.join("\n")
		.trim();
	const errors = [];

	if (findEscapedNewline(cleaned)) {
		errors.push("構造用の改行に文字列 \\n を使わないでください。");
	}
	if (ENGLISH_SECTION.test(cleaned)) {
		errors.push(
			"Why/What/Verify/Riskなどの英語の項目ラベルを使わないでください。",
		);
	}

	const lines = cleaned.split("\n");
	const subject = lines[0] ?? "";
	const match = subject.match(SUBJECT);
	if (!match) {
		errors.push("件名をConventional Commits形式で書いてください。");
	} else if (!JAPANESE_TEXT.test(match[1])) {
		errors.push("件名の要約を日本語で書いてください。");
	}

	if (lines.length === 1) {
		errors.push("変更の理由と主な変更内容を含む日本語の本文を書いてください。");
		return errors;
	}
	if (lines[1] !== "") {
		errors.push("件名と本文の間に空行を1行入れてください。");
	}

	const rest = lines.slice(2);
	const footerIndex = rest.findIndex((line) => FOOTER.test(line));
	let bodyLines = rest;
	if (footerIndex >= 0) {
		bodyLines = rest.slice(0, footerIndex);
		if (bodyLines.at(-1) === "") {
			bodyLines.pop();
		} else if (bodyLines.length > 0) {
			errors.push("本文とフッターの間に空行を1行入れてください。");
		}
		const footerLines = rest.slice(footerIndex);
		if (footerLines.some((line) => line === "")) {
			errors.push("フッター内に空行を入れないでください。");
		}
		if (footerLines.some((line) => !FOOTER.test(line))) {
			errors.push(
				"フッターはRefs、Agent、BREAKING CHANGEまたはGit標準の署名項目だけにしてください。",
			);
		}
		validateRefsFooters(footerLines, options.knownTaskIds, errors);
		validateAgentFooters(footerLines, errors);
	}

	const hasRedundantBlankLine =
		bodyLines[0] === "" ||
		bodyLines.at(-1) === "" ||
		bodyLines.some(
			(line, index) => index > 0 && line === "" && bodyLines[index - 1] === "",
		);
	if (hasRedundantBlankLine) {
		errors.push("空行は件名・段落・フッターの区切りに1行ずつ入れてください。");
	}

	const body = bodyLines.join("\n").trim();
	if (!body) {
		errors.push("変更の理由と主な変更内容を含む日本語の本文を書いてください。");
	} else if (!JAPANESE_TEXT.test(body)) {
		errors.push("本文を日本語で書いてください。");
	}

	return [...new Set(errors)];
}

function check(label, message, options = {}) {
	const errors = validateCommitMessage(message, options);
	for (const error of errors) console.error(`${label}: ${error}`);
	return errors.length === 0;
}

/* Gitフックは編集中のファイル（実在タスク検証あり）を、手動確認は指定コミット範囲（構文・形式検証）を検査する。 */
if (import.meta.main) {
	const args = process.argv.slice(2);
	let passed = true;
	if (args[0] === "--file") {
		if (!args[1])
			throw new Error(
				"--fileにはコミットメッセージファイルを指定してください。",
			);
		const knownTaskIds = collectKnownTaskIds();
		passed = check(args[1], readFileSync(args[1], "utf8"), { knownTaskIds });
	} else {
		const revision = args[0] ?? "HEAD";
		const hashes = execFileSync(
			"git",
			revision.includes("..")
				? ["rev-list", revision]
				: ["rev-list", "-1", revision],
			{ encoding: "utf8" },
		)
			.trim()
			.split("\n")
			.filter(Boolean);
		for (const hash of hashes) {
			const message = execFileSync("git", ["show", "-s", "--format=%B", hash], {
				encoding: "utf8",
			});
			if (!check(hash, message)) passed = false;
		}
	}
	if (!passed) process.exitCode = 1;
}
