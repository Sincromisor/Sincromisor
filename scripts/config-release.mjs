/** イメージと同じ履歴タグで配布物を引き継ぎ、確認できた資産だけを再利用する。 */
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const binary = "sincromisor-config-linux-amd64";
const assets = [binary, "checksums.txt"];
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const checksum = (hash) => `${hash}  ${binary}\n`;
const folder = ({ root, tag }) => join(root, "work", "config-releases", tag);

/** 作業ツリーの設定や go.work を読まず、コミットの展開先だけから静的にビルドする。 */
export function buildConfig(release, source, run) {
	const dir = folder(release);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, binary);
	run(
		"go",
		[
			"build",
			"-mod=readonly",
			"-trimpath",
			"-buildvcs=false",
			"-o",
			path,
			"./cmd/sincromisor-config",
		],
		{
			cwd: join(source, "sincromisor-config"),
			env: {
				...process.env,
				GOWORK: "off",
				CGO_ENABLED: "0",
				GOOS: "linux",
				GOARCH: "amd64",
				GOFLAGS: "",
			},
		},
	);
	const digest = sha256(readFileSync(path));
	writeFileSync(join(dir, "checksums.txt"), checksum(digest));
	writeFileSync(
		join(dir, "source.json"),
		JSON.stringify({ sha: release.sha, tag: release.tag, digest }),
	);
}

/** 送信開始前と再開時に、同じ版のファイルが残っていることを確認する。 */
export function checkConfig(release) {
	const dir = folder(release);
	const state = JSON.parse(readFileSync(join(dir, "source.json"), "utf8"));
	if (
		state.sha !== release.sha ||
		state.tag !== release.tag ||
		!release.tag.endsWith(`-${release.sha.slice(0, 12)}`) ||
		sha256(readFileSync(join(dir, binary))) !== state.digest ||
		readFileSync(join(dir, "checksums.txt"), "utf8") !== checksum(state.digest)
	)
		throw new Error("設定ツールとイメージの公開元が一致しません");
}

function remote(release, run) {
	const { tag, repository, sha } = release;
	const api = `repos/${repository}`;
	const refs = JSON.parse(
		run("gh", ["api", `${api}/git/matching-refs/tags/${tag}`]),
	);
	const ref = refs.find((item) => item.ref === `refs/tags/${tag}`);
	if (ref && ref.object.sha !== sha)
		throw new Error("既存の Git タグのコミットが異なります");
	const pages = JSON.parse(
		run("gh", ["api", "--paginate", "--slurp", `${api}/releases?per_page=100`]),
	);
	const found = pages.flat().find((item) => item.tag_name === tag);
	if (found && (found.draft ? found.target_commitish !== sha : !ref))
		throw new Error("既存の公開元を確認できません");
	return found;
}

/** GHCR への送信前と Release 変更直前に同じ照合を行う。取得失敗は未作成と区別する。 */
export function preflightConfig(release, run) {
	checkConfig(release);
	const { repository, sha } = release;
	const dir = folder(release);
	const commit = JSON.parse(
		run("gh", ["api", `repos/${repository}/commits/${sha}`]),
	);
	if (commit.sha !== sha)
		throw new Error("GitHub 上に対象コミットがありません");
	const found = remote(release, run);
	if (!found) return { found, missing: [] };
	const missing = [];
	for (const name of assets) {
		const asset = found.assets.find((a) => a.name === name);
		if (!asset) {
			missing.push(join(dir, name));
			continue;
		}
		const data = run(
			"gh",
			[
				"api",
				`repos/${repository}/releases/assets/${asset.id}`,
				"-H",
				"Accept: application/octet-stream",
			],
			{ encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
		);
		if (!readFileSync(join(dir, name)).equals(data))
			throw new Error(`既存の配布物が異なります: ${name}`);
	}

	if (found.immutable && missing.length)
		throw new Error("変更できないリリースに不足資産があります");
	return { found, missing };
}

/** 途中で止まった下書きも検索し、既存資産の内容が違う場合は上書きしない。 */
export function publishConfig(release, run) {
	const { tag, repository, sha } = release;
	const dir = folder(release);
	const gh = (action, ...args) =>
		run("gh", ["release", action, tag, "--repo", repository, ...args]);
	const { found, missing } = preflightConfig(release, run);
	if (!found) {
		gh(
			"create",
			"--draft",
			"--target",
			sha,
			"--title",
			tag,
			"--notes",
			`Sincromisor ${sha}`,
			...assets.map((name) => join(dir, name)),
		);
	} else {
		if (missing.length) gh("upload", ...missing);
	}
	if (!found || found.draft) gh("edit", "--draft=false");
	const published = remote(release, run);
	if (!published || published.draft)
		throw new Error("GitHub Release の公開を確認できません");
	verifyDownload(release, run);
}

function verifyDownload(release, run) {
	const dir = mkdtempSync(join(tmpdir(), "sincromisor-release-"));
	try {
		for (const name of assets) {
			const url =
				"https://github.com/" +
				release.repository +
				"/releases/download/" +
				release.tag +
				"/" +
				name;
			const path = join(dir, name);
			run("curl", [
				"-q",
				"-fsSL",
				"--proto",
				"=https",
				"--proto-redir",
				"=https",
				"--retry",
				"3",
				"-o",
				path,
				url,
			]);
			if (!readFileSync(path).equals(readFileSync(join(folder(release), name))))
				throw new Error(`匿名取得した配布物が異なります: ${name}`);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
