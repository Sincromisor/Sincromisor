#!/usr/bin/env node
/**
 * ローカルDockerイメージを現行Compose定義・Dockerfile・実コンテナから機械分類し、
 * 安全に棚卸し・整理するためのCLI。
 *
 * 区分:
 * - active: 現行Compose、現行DockerfileのFROM、または稼働・停止中コンテナが参照しているイメージ
 * - ephemeral: 一時検証用の名前空間・ラベル・既知の旧検証命名パターンに該当するイメージ
 * - stale: 正規レジストリや既知外部リポジトリの旧版・履歴タグ・タグ無し(dangling)イメージ
 * - unrelated: 上記以外の他プロジェクト用イメージ（削除対象外）
 *
 * 使い方:
 *   node scripts/docker-images-audit.mjs [audit] [--json]
 *   node scripts/docker-images-audit.mjs clean [--target=ephemeral|stale|all] [--apply] [--json]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_REGISTRY = "ghcr.io/sincromisor";
const EPHEMERAL_PREFIX = "local.sincromisor.test/";
const RECOGNIZER_LAYOUTS = ["current", "cpu-chat", "hybrid", "gemma-chat"];
const RECOGNIZER_MODELS = ["parakeet", "nemo"];

// 過去の検証作業で使われた非標準のリポジトリ名パターン。正規レジストリ配下には適用しない。
const LEGACY_EPHEMERAL_PATTERNS = [
	/^sincro-[a-z0-9-]+(?:\/|$)/,
	/^sincromisor-[a-z0-9-]+(?:\/|$)/,
];

/** Docker参照の暗黙の docker.io / library / :latest を揃えて比較可能にする。 */
export function normalizeImageRef(ref) {
	if (!ref || typeof ref !== "string") return "";
	let value = ref.trim();
	if (!value || value === "<none>:<none>") return "<none>:<none>";

	// ダイジェスト付き参照（repo:tag@sha256:... または repo@sha256:...）は比較用にリポジトリ部分を正規化する。
	const atIndex = value.indexOf("@");
	const digest = atIndex >= 0 ? value.slice(atIndex) : "";
	let namePart = atIndex >= 0 ? value.slice(0, atIndex) : value;

	// ポート番号付きレジストリ（例: 127.0.0.1:5000/foo）とタグ区切りを区別する。
	const lastSlash = namePart.lastIndexOf("/");
	const lastColon = namePart.lastIndexOf(":");
	let repo = namePart;
	let tag = "";
	if (lastColon > lastSlash) {
		repo = namePart.slice(0, lastColon);
		tag = namePart.slice(lastColon + 1);
	}

	repo = normalizeRepoName(repo);
	if (!digest && !tag) tag = "latest";
	return `${repo}${tag ? `:${tag}` : ""}${digest}`;
}

/** リポジトリ名から docker.io / library の省略表記ゆれを取り除く。 */
export function normalizeRepoName(repo) {
	let value = (repo ?? "").trim();
	if (value.startsWith("docker.io/")) value = value.slice("docker.io/".length);
	if (value.startsWith("registry-1.docker.io/"))
		value = value.slice("registry-1.docker.io/".length);
	if (value.startsWith("library/")) value = value.slice("library/".length);
	return value;
}

/** 正規化済み参照からリポジトリ部だけを返す。 */
export function extractRepoName(ref) {
	const normalized = normalizeImageRef(ref);
	if (!normalized || normalized === "<none>:<none>") return "";
	const withoutDigest = normalized.split("@")[0];
	const lastSlash = withoutDigest.lastIndexOf("/");
	const lastColon = withoutDigest.lastIndexOf(":");
	return lastColon > lastSlash
		? withoutDigest.slice(0, lastColon)
		: withoutDigest;
}

/**
 * Dockerfile本文から外部基底イメージ参照を抽出する。
 * マルチステージ内の別ステージ名参照（AS <alias>）は除外する。
 */
export function parseDockerfileBaseImages(content) {
	const stages = new Set();
	const refs = new Set();
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const match = line.match(
			/^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i,
		);
		if (!match) continue;
		const [, rawRef, alias] = match;
		if (alias) stages.add(alias.toLowerCase());
		if (
			rawRef.toLowerCase() === "scratch" ||
			stages.has(rawRef.toLowerCase()) ||
			rawRef.includes("$")
		)
			continue;
		refs.add(normalizeImageRef(rawRef));
	}
	return [...refs];
}

/** Docker/ 配下の全Dockerfileを再帰走査して基底イメージ参照を収集する。 */
export function collectDockerfileBaseImages(projectRoot) {
	const dockerDir = join(projectRoot, "Docker");
	if (!existsSync(dockerDir)) return new Set();
	const refs = new Set();
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const fullPath = join(dir, entry.name);
			if (entry.isDirectory()) walk(fullPath);
			else if (entry.isFile() && entry.name === "Dockerfile") {
				for (const ref of parseDockerfileBaseImages(
					readFileSync(fullPath, "utf8"),
				))
					refs.add(ref);
			}
		}
	};
	walk(dockerDir);
	return refs;
}

/**
 * ローカルイメージ一覧を active / ephemeral / stale / unrelated へ分類する。
 *
 * 引数:
 * - images: { id, repoTags, repoDigests, size, created, labels } の配列
 * - context: {
 *     composeRefs: Set<string>,      // 現行Composeが参照する正規化済みイメージ名
 *     dockerfileRefs: Set<string>,   // 現行DockerfileのFROM参照（正規化済み）
 *     containerImageIds: Map<string, string[]>, // コンテナ参照イメージID -> コンテナ名一覧
 *     registries: Set<string>,       // 管理対象レジストリ接頭辞（末尾スラッシュなし）
 *   }
 */
export function classifyImages(images, context) {
	const composeRefs = new Set(
		[...(context.composeRefs ?? [])].map(normalizeImageRef).filter(Boolean),
	);
	const dockerfileRefs = new Set(
		[...(context.dockerfileRefs ?? [])].map(normalizeImageRef).filter(Boolean),
	);
	const containerImageIds = context.containerImageIds ?? new Map();
	const registries = new Set(
		[DEFAULT_REGISTRY, ...(context.registries ?? [])]
			.map((r) => normalizeRepoName(r).replace(/\/+$/, ""))
			.filter(Boolean),
	);

	// 現行Compose・Dockerfileで使われている既知リポジトリ集合。同一リポジトリの旧版を stale と判定する。
	const knownRepos = new Set(
		[...composeRefs, ...dockerfileRefs].map(extractRepoName).filter(Boolean),
	);

	// 1パス目で現役イメージIDの集合を確定させ、別タグ共有時の誤削除を防ぐ。
	const activeImageIds = new Set(containerImageIds.keys());
	for (const image of images) {
		const tags = (image.repoTags ?? []).map(normalizeImageRef);
		const digests = (image.repoDigests ?? []).map(normalizeImageRef);
		if (
			tags.some((t) => composeRefs.has(t) || dockerfileRefs.has(t)) ||
			digests.some((d) => composeRefs.has(d) || dockerfileRefs.has(d))
		) {
			activeImageIds.add(image.id);
		}
	}

	const entries = [];
	for (const image of images) {
		const labels = image.labels ?? {};
		const isEphemeralLabel = labels["dev.sincromisor.ephemeral"] === "true";
		const taskLabel = labels["dev.sincromisor.task"] ?? null;
		const containers = containerImageIds.get(image.id) ?? [];
		const repoTags = (image.repoTags ?? []).filter(
			(t) => t && t !== "<none>:<none>",
		);
		const repoDigests = (image.repoDigests ?? []).filter(Boolean);

		// タグが複数ある場合はタグごとに評価し、タグ無しイメージは1エントリとして扱う。
		const candidates = repoTags.length
			? repoTags.map((tag) => ({
					rawRef: tag,
					normalizedRef: normalizeImageRef(tag),
					untagged: false,
				}))
			: [
					{
						rawRef: repoDigests[0] ?? "<none>:<none>",
						normalizedRef: repoDigests[0]
							? normalizeImageRef(repoDigests[0])
							: "<none>:<none>",
						untagged: true,
					},
				];

		for (const candidate of candidates) {
			const repo = extractRepoName(candidate.normalizedRef);
			const inManagedRegistry = [...registries].some((reg) =>
				repo.startsWith(`${reg}/`),
			);
			const isActiveRef =
				composeRefs.has(candidate.normalizedRef) ||
				dockerfileRefs.has(candidate.normalizedRef) ||
				(candidate.untagged &&
					repoDigests.some(
						(d) =>
							composeRefs.has(normalizeImageRef(d)) ||
							dockerfileRefs.has(normalizeImageRef(d)),
					));
			const reasons = [];
			if (containers.length)
				reasons.push(`container:${containers.join(",")}`);
			if (
				composeRefs.has(candidate.normalizedRef) ||
				(candidate.untagged &&
					repoDigests.some((d) => composeRefs.has(normalizeImageRef(d))))
			)
				reasons.push("compose");
			if (
				dockerfileRefs.has(candidate.normalizedRef) ||
				(candidate.untagged &&
					repoDigests.some((d) => dockerfileRefs.has(normalizeImageRef(d))))
			)
				reasons.push("dockerfile");

			let category = "unrelated";
			if (isActiveRef || (candidate.untagged && containers.length > 0)) {
				category = "active";
			} else if (
				isEphemeralLabel ||
				repo.startsWith(EPHEMERAL_PREFIX) ||
				(!inManagedRegistry &&
					LEGACY_EPHEMERAL_PATTERNS.some((pattern) => pattern.test(repo)))
			) {
				category = "ephemeral";
				reasons.push(
					isEphemeralLabel
						? `ephemeral-label${taskLabel ? `:${taskLabel}` : ""}`
						: repo.startsWith(EPHEMERAL_PREFIX)
							? "ephemeral-namespace"
							: "legacy-ephemeral-name",
				);
			} else if (
				containers.length > 0 &&
				(inManagedRegistry || knownRepos.has(repo))
			) {
				// 現行定義から外れていても実コンテナが使用中なら現役保護とする。
				category = "active";
			} else if (candidate.untagged && repo === "") {
				category = "stale";
				reasons.push("dangling");
			} else if (inManagedRegistry) {
				category = "stale";
				reasons.push("managed-registry-unused");
			} else if (knownRepos.has(repo)) {
				category = "stale";
				reasons.push(
					candidate.untagged ? "known-repo-untagged" : "known-repo-old-tag",
				);
			} else if (containers.length > 0) {
				category = "active";
			} else {
				reasons.push("external-project");
			}

			// 削除時に使う安全な参照。タグ無しで現役IDを共有する場合は削除対象にしない。
			const sharedWithActiveId =
				category !== "active" && activeImageIds.has(image.id);
			const removable =
				(category === "ephemeral" || category === "stale") &&
				(!candidate.untagged || !sharedWithActiveId);
			const removeTarget = candidate.untagged ? image.id : candidate.rawRef;

			entries.push({
				category,
				id: image.id,
				shortId: image.id.replace(/^sha256:/, "").slice(0, 12),
				ref: candidate.rawRef,
				normalizedRef: candidate.normalizedRef,
				untagged: candidate.untagged,
				size: image.size ?? 0,
				created: image.created ?? "",
				reasons,
				sharedWithActiveId,
				removable,
				removeTarget,
			});
		}
	}
	return entries;
}

/** 削除対象の区分に一致し、かつ安全に削除できるエントリだけを返す。 */
export function selectCleanTargets(entries, target) {
	const allowed =
		target === "all" ? new Set(["ephemeral", "stale"]) : new Set([target]);
	const seen = new Set();
	return entries.filter((entry) => {
		if (!allowed.has(entry.category) || !entry.removable) return false;
		if (seen.has(entry.removeTarget)) return false;
		seen.add(entry.removeTarget);
		return true;
	});
}

/** シェルを介さずCLIを実行する。 */
function run(program, args, options = {}) {
	return execFileSync(program, args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		...options,
	});
}

/** 既存 .env から秘密以外のイメージ関連変数だけを読み取る。 */
function readEnvRegistryHint(envPath) {
	if (!existsSync(envPath)) return [];
	const registries = [];
	for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const match = trimmed.match(/^SINCRO_REGISTRY_NAME\s*=\s*(.+)$/);
		if (match) registries.push(match[1].trim().replace(/^['"]|['"]$/g, ""));
	}
	return registries;
}

/** Compose構成から現行イメージ参照を網羅的に収集する。 */
function collectComposeReferences(projectRoot, execFn = run) {
	const refs = new Set();
	const baseEnv = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !key.startsWith("SINCRO_") && !key.startsWith("COMPOSE_"),
		),
	);

	const loadCompose = (envFile, composeFiles, extraEnv = {}) => {
		const args = [
			"compose",
			"--project-directory",
			projectRoot,
			"--env-file",
			envFile,
			...composeFiles.flatMap((file) => ["-f", file]),
			"--profile",
			"*",
			"config",
			"--format",
			"json",
		];
		const config = JSON.parse(
			execFn("docker", args, { env: { ...baseEnv, ...extraEnv } }),
		);
		for (const service of Object.values(config.services ?? {})) {
			if (typeof service.image === "string" && service.image.trim()) {
				refs.add(normalizeImageRef(service.image));
			}
		}
	};

	const sampleEnv = join(projectRoot, "examples/compose.env");
	const rootCompose = join(projectRoot, "compose.yml");
	const mediamtxCompose = join(projectRoot, "compose/mediamtx.yml");

	// 全認識器レイアウトとGPU認識モデルの組合せを保護対象に含める。
	for (const layout of RECOGNIZER_LAYOUTS) {
		for (const model of RECOGNIZER_MODELS) {
			loadCompose(sampleEnv, [rootCompose], {
				SINCRO_RECOGNIZER_LAYOUT: layout,
				SINCRO_RECOGNIZER_MODEL: model,
			});
		}
	}
	if (existsSync(mediamtxCompose)) {
		loadCompose(sampleEnv, [rootCompose, mediamtxCompose]);
	}

	// 運用中の .env があれば、その展開結果も保護対象へ加える（設定値は出力しない）。
	const localEnv = join(projectRoot, ".env");
	if (existsSync(localEnv)) {
		try {
			loadCompose(localEnv, [rootCompose]);
		} catch {
			// .env が分散必須項目未設定などで単独展開できない場合はサンプル集合のみで続行する。
		}
	}

	return refs;
}

/** 稼働・停止中の全コンテナが参照しているイメージIDを取得する。 */
function collectContainerImageIds(execFn = run) {
	const rawIds = execFn("docker", ["ps", "-aq"]).trim();
	const map = new Map();
	if (!rawIds) return map;
	const ids = rawIds.split(/\r?\n/).filter(Boolean);
	const inspected = JSON.parse(execFn("docker", ["inspect", ...ids]));
	for (const container of inspected) {
		const imageId = container.Image;
		const name = (container.Name ?? container.Id ?? "").replace(/^\//, "");
		if (!imageId) continue;
		const list = map.get(imageId) ?? [];
		list.push(name);
		map.set(imageId, list);
	}
	return map;
}

/** ローカルのトップレベルDockerイメージ一覧とメタデータを取得する。 */
function collectLocalImages(execFn = run) {
	const rawIds = execFn("docker", ["image", "ls", "-q", "--no-trunc"]).trim();
	if (!rawIds) return [];
	const uniqueIds = [...new Set(rawIds.split(/\r?\n/).filter(Boolean))];
	const inspected = JSON.parse(
		execFn("docker", ["image", "inspect", ...uniqueIds]),
	);
	return inspected.map((item) => ({
		id: item.Id,
		repoTags: item.RepoTags ?? [],
		repoDigests: item.RepoDigests ?? [],
		size: item.Size ?? 0,
		created: item.Created ?? "",
		labels: item.Config?.Labels ?? {},
	}));
}

/** バイト数を人間が読みやすい単位へ整形する。 */
function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	const units = ["B", "KiB", "MiB", "GiB", "TiB"];
	let value = bytes;
	let index = 0;
	while (value >= 1024 && index < units.length - 1) {
		value /= 1024;
		index += 1;
	}
	return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

/** 区分ごとの棚卸し結果を標準出力へ表示する。 */
function printAuditReport(entries, dfSummary) {
	const order = ["active", "ephemeral", "stale", "unrelated"];
	const titles = {
		active: "Active（現役: Compose / Dockerfile / 実コンテナ参照）",
		ephemeral: "Ephemeral（一時検証用イメージ）",
		stale: "Stale（旧版・履歴タグ・タグ無し）",
		unrelated: "Unrelated（他プロジェクト: 削除対象外）",
	};

	console.log("=== Docker イメージ棚卸し結果 ===");
	for (const category of order) {
		const group = entries.filter((e) => e.category === category);
		const uniqueSize = new Map(group.map((e) => [e.id, e.size]));
		const totalSize = [...uniqueSize.values()].reduce((a, b) => a + b, 0);
		console.log(
			`\n[${titles[category]}] ${group.length}件 (重複ID除く見かけ合計: ${formatBytes(totalSize)})`,
		);
		if (!group.length) {
			console.log("  (なし)");
			continue;
		}
		for (const item of group) {
			const note = item.sharedWithActiveId
				? " [現役ID共有: タグ解除のみ]"
				: "";
			console.log(
				`  - ${item.ref} (${item.shortId}, ${formatBytes(item.size)}) [${item.reasons.join(", ")}]${note}`,
			);
		}
	}

	if (dfSummary) {
		console.log("\n=== docker system df ===");
		console.log(dfSummary.trim());
	}
}

/** CLI引数を解析して検証する。 */
export function parseArgs(argv) {
	let command = "audit";
	let json = false;
	let apply = false;
	let target = "ephemeral";
	const positional = [];

	for (const arg of argv) {
		if (arg === "--json") json = true;
		else if (arg === "--apply") apply = true;
		else if (arg.startsWith("--target=")) target = arg.slice("--target=".length);
		else if (arg.startsWith("-")) throw new Error(`未対応のオプション: ${arg}`);
		else positional.push(arg);
	}

	if (positional.length > 1) {
		throw new Error(
			"使い方: node scripts/docker-images-audit.mjs [audit|clean] [--target=ephemeral|stale|all] [--apply] [--json]",
		);
	}
	if (positional.length === 1) command = positional[0];
	if (!["audit", "clean"].includes(command)) {
		throw new Error(`未対応のコマンド: ${command}`);
	}
	if (!["ephemeral", "stale", "all"].includes(target)) {
		throw new Error(`--target は ephemeral|stale|all を指定してください: ${target}`);
	}
	if (command === "audit" && apply) {
		throw new Error("--apply は clean コマンドでのみ指定できます");
	}
	return { command, json, apply, target };
}

/** CLIの主処理を実行する。 */
function main() {
	const options = parseArgs(process.argv.slice(2));
	const composeRefs = collectComposeReferences(root);
	const dockerfileRefs = collectDockerfileBaseImages(root);
	const containerImageIds = collectContainerImageIds();
	const registries = new Set([
		DEFAULT_REGISTRY,
		...readEnvRegistryHint(join(root, ".env")),
	]);
	const localImages = collectLocalImages();
	const entries = classifyImages(localImages, {
		composeRefs,
		dockerfileRefs,
		containerImageIds,
		registries,
	});

	if (options.command === "audit") {
		let dfSummary = "";
		try {
			dfSummary = run("docker", ["system", "df"]);
		} catch {
			dfSummary = "";
		}
		if (options.json) {
			console.log(JSON.stringify({ entries }, null, 2));
		} else {
			printAuditReport(entries, dfSummary);
		}
		return;
	}

	const targets = selectCleanTargets(entries, options.target);
	if (!options.apply) {
		if (options.json) {
			console.log(
				JSON.stringify(
					{
						mode: "dry-run",
						target: options.target,
						targets,
					},
					null,
					2,
				),
			);
			return;
		}
		console.log(
			`=== 削除計画 (dry-run / target=${options.target}): ${targets.length}件 ===`,
		);
		if (!targets.length) {
			console.log("削除対象はありません。");
			return;
		}
		for (const item of targets) {
			const note = item.sharedWithActiveId
				? " (現役ID共有のためタグのみ解除)"
				: "";
			console.log(
				`  docker image rm ${item.removeTarget}  # ${item.category}, ${item.shortId}, ${formatBytes(item.size)}${note}`,
			);
		}
		console.log(
			"\n実行するには --apply を付けて再実行してください（--force は使用しません）。",
		);
		return;
	}

	const results = [];
	for (const item of targets) {
		try {
			run("docker", ["image", "rm", item.removeTarget]);
			results.push({ target: item.removeTarget, status: "removed" });
			if (!options.json) console.log(`削除完了: ${item.removeTarget}`);
		} catch (error) {
			const message =
				error.stderr?.toString().trim() || error.message || String(error);
			results.push({ target: item.removeTarget, status: "failed", message });
			if (!options.json)
				console.error(`削除失敗: ${item.removeTarget} (${message})`);
		}
	}
	if (options.json) {
		console.log(
			JSON.stringify({ mode: "apply", target: options.target, results }, null, 2),
		);
	}
	if (results.some((r) => r.status === "failed")) {
		process.exitCode = 1;
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		main();
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
