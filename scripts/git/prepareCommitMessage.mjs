#!/usr/bin/env node
/**
 * Git の `prepare-commit-msg` フックから呼び出され、エージェント実行環境でのコミットに
 * `Agent:` トレーラーを補完・付与する。
 *
 * 設計方針:
 * - 手動コミットや未知の環境では一切変更せず、別エージェントや手作業を妨げない。
 * - 公開境界（`tasks/publication-boundary.md`）を守るため、トークン・会話ID・ホスト情報は
 *   一切扱わず、公開可能なハーネス名と検証済みのバージョン文字列だけを使用する。
 * - 既に `Agent:` 行にバージョンが含まれる場合や、マージ・スカッシュ時は書き換えず冪等に保つ。
 */

import { readFileSync, writeFileSync } from "node:fs";

const FOOTER = /^(?:Refs|Agent|BREAKING CHANGE|Co-authored-by|Signed-off-by):/;
/** バージョン文字列として許容する安全な文字集合（空白や秘密情報断片の混入を防ぐ）。 */
const SAFE_VERSION = /^[A-Za-z0-9._+-]+$/;

/**
 * 環境変数から公開可能なバージョン文字列を取り出す。
 * @param {string | undefined} raw
 * @returns {string | null}
 */
function sanitizeVersion(raw) {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed || !SAFE_VERSION.test(trimmed)) return null;
	return trimmed;
}

/**
 * 実行時の環境変数からコミット元のエージェント種別とバージョンを判定する。
 *
 * 手動ターミナルや対応する環境変数を持たない環境では `null` を返し、
 * コミットメッセージを無変更のまま通過させる。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ name: string, version: string | null } | null}
 */
export function detectAgentFromEnv(env = process.env) {
	if (env.GIT_NO_AGENT_TRAILER === "1") return null;

	if (env.ANTIGRAVITY_AGENT === "1") {
		return {
			name: "Antigravity",
			version: sanitizeVersion(env.ANTIGRAVITY_LS_VERSION),
		};
	}

	if (env.CLAUDECODE === "1") {
		return {
			name: "Claude Code",
			version: sanitizeVersion(env.CLAUDE_CODE_VERSION),
		};
	}

	if (
		env.CODEX_CI === "1" ||
		(typeof env.CODEX_SANDBOX === "string" &&
			env.CODEX_SANDBOX.trim() !== "") ||
		(typeof env.CODEX_THREAD_ID === "string" &&
			env.CODEX_THREAD_ID.trim() !== "")
	) {
		return {
			name: "Codex",
			version: sanitizeVersion(env.CODEX_VERSION),
		};
	}

	return null;
}

/**
 * ハーネス名と任意のバージョンから既定の `Agent:` 値を組み立てる。
 * @param {{ name: string, version: string | null }} agent
 * @returns {string}
 */
function formatDefaultAgentValue(agent) {
	return agent.version ? `${agent.name} ${agent.version}` : agent.name;
}

/**
 * 既存の `Agent:` 行にバージョンが未記載であれば、同一ハーネス実行時のみバージョンを補完する。
 *
 * 例: `Agent: Antigravity (Gemini 4 Carbon)` + `version="cli-2.35.1"`
 *  -> `Agent: Antigravity cli-2.35.1 (Gemini 4 Carbon)`
 *
 * @param {string} line
 * @param {{ name: string, version: string | null }} agent
 * @returns {string}
 */
function completeExistingAgentLine(line, agent) {
	if (!agent.version) return line;
	const rawValue = line.slice("Agent:".length).trim();
	const escapedName = agent.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const withoutVersionPattern = new RegExp(
		`^${escapedName}(?:\\s+(\\([^)]+\\)))?$`,
	);
	const match = rawValue.match(withoutVersionPattern);
	if (!match) return line;
	const modelSuffix = match[1] ? ` ${match[1]}` : "";
	return `Agent: ${agent.name} ${agent.version}${modelSuffix}`;
}

/**
 * コミットメッセージ文字列へ `Agent:` トレーラーを補完または挿入した文字列を返す純粋関数。
 *
 * Git が末尾に付与する `#` 始まりの編集用コメントブロックは位置を保ったまま温存し、
 * 件名・本文が揃っていない未完成メッセージは変更しない。
 *
 * @param {string} rawMessage
 * @param {{ name: string, version: string | null } | null} agent
 * @param {string} [source] `prepare-commit-msg` の第2引数（`merge` / `squash` 等）
 * @returns {string}
 */
export function applyAgentTrailer(rawMessage, agent, source = "") {
	if (!agent) return rawMessage;
	if (source === "merge" || source === "squash") return rawMessage;

	const normalized = rawMessage.replace(/\r\n?/g, "\n");
	const hasTrailingNewline = normalized.endsWith("\n");
	const lines = normalized.split("\n");
	if (hasTrailingNewline) lines.pop();

	// 末尾に連続する `#` コメント行（およびその直前の空行）を切り離して温存する
	let commentStart = lines.length;
	while (commentStart > 0 && lines[commentStart - 1].startsWith("#")) {
		commentStart--;
	}
	const contentLines = lines.slice(0, commentStart);
	const commentLines = lines.slice(commentStart);

	// 末尾の余分な空行を一旦退避し、実質的なメッセージ行を取り出す
	let trailingBlankCount = 0;
	while (contentLines.length > 0 && contentLines.at(-1) === "") {
		contentLines.pop();
		trailingBlankCount++;
	}

	// 件名と本文が揃っていない（空テンプレートなど）場合は手を加えない
	const nonCommentNonEmpty = contentLines.filter(
		(l) => l.trim() !== "" && !l.startsWith("#"),
	);
	if (nonCommentNonEmpty.length < 2) return rawMessage;

	const existingIdx = contentLines.findIndex((l) => l.startsWith("Agent:"));
	if (existingIdx >= 0) {
		contentLines[existingIdx] = completeExistingAgentLine(
			contentLines[existingIdx],
			agent,
		);
	} else {
		const agentLine = `Agent: ${formatDefaultAgentValue(agent)}`;
		// 末尾の連続するフッター段落を探し、その先頭へ挿入する
		let footerStart = contentLines.length;
		while (footerStart > 0 && FOOTER.test(contentLines[footerStart - 1])) {
			footerStart--;
		}
		const hasSeparatedFooterBlock =
			footerStart < contentLines.length &&
			footerStart >= 2 &&
			contentLines[footerStart - 1] === "";

		if (hasSeparatedFooterBlock) {
			contentLines.splice(footerStart, 0, agentLine);
		} else {
			contentLines.push("", agentLine);
		}
	}

	const rebuilt = [
		...contentLines,
		...Array(trailingBlankCount).fill(""),
		...commentLines,
	].join("\n");
	return hasTrailingNewline || rebuilt.length > 0 ? `${rebuilt}\n` : rebuilt;
}

if (import.meta.main) {
	const [filePath, source = ""] = process.argv.slice(2);
	if (!filePath) {
		console.error(
			"エラー: prepareCommitMessage.mjs にはコミットメッセージファイルを指定してください。",
		);
		process.exit(1);
	}
	const current = readFileSync(filePath, "utf8");
	const agent = detectAgentFromEnv(process.env);
	const updated = applyAgentTrailer(current, agent, source);
	if (updated !== current) {
		writeFileSync(filePath, updated, "utf8");
	}
}
