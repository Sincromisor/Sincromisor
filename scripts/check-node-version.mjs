// 導入とセットアップで同じ宣言を検査し、メジャー版の不整合によるロック破壊を防ぐ。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { engines } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const npmVersion = execFileSync("npm", ["--version"], {
	encoding: "utf8",
}).trim();

// preinstall は node_modules 導入前に走るため、標準モジュールだけで単純な範囲式を判定する。
const parseVersion = (value) =>
	value.split(".").map((part) => Number.parseInt(part, 10));
const compareVersions = (left, right) => {
	for (let i = 0; i < 3; i += 1) {
		const diff = (left[i] ?? 0) - (right[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
};
const satisfies = (actual, range) =>
	range
		.trim()
		.split(/\s+/)
		.every((clause) => {
			const match = /^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2})$/.exec(clause);
			if (!match) return false;
			const [, op = "=", target] = match;
			const diff = compareVersions(parseVersion(actual), parseVersion(target));
			if (op === ">=") return diff >= 0;
			if (op === "<=") return diff <= 0;
			if (op === ">") return diff > 0;
			if (op === "<") return diff < 0;
			return diff === 0;
		});

if (
	!satisfies(process.versions.node, engines.node) ||
	!satisfies(npmVersion, engines.npm)
) {
	console.error(
		`Node.js ${engines.node} / npm ${engines.npm} が必要です（現在: Node.js ${process.versions.node} / npm ${npmVersion}）。公式配布または既存のバージョン管理ツールで切り替えて再実行してください。`,
	);
	process.exitCode = 1;
}
