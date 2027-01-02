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
 *   node scripts/docker-images-audit.mjs prune-cache [--type=cachemount|all] [--reserved-space=<サイズ>] [--apply] [--json]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSizeBytes, withStorage } from "./docker-capacity.mjs";
export { parseSizeBytes };

// 定期処理は固定したスクリプトを使い、作業ディレクトリのComposeを検査する。
const root = process.cwd();
const DEFAULT_REGISTRY = "ghcr.io/sincromisor";
const EPHEMERAL_PREFIX = "local.sincromisor.test/";
const RECOGNIZER_LAYOUTS = ["current", "cpu-chat", "cpu-sincro", "cpu-all"];

// 過去の検証作業で使われた非標準のリポジトリ名パターン。正規レジストリ配下には適用しない。
const LEGACY_EPHEMERAL_PATTERNS = [
	/^sincro-[a-z0-9-]+(?:\/|$)/,
	/^sincromisor-[a-z0-9-]+(?:\/|$)/,
];

/** Docker参照の暗黙の docker.io / library / :latest を揃えて比較可能にする。 */
export function normalizeImageRef(ref) {
	if (!ref || typeof ref !== "string") return "";
	const value = ref.trim();
	if (!value || value === "<none>:<none>") return "<none>:<none>";

	// ダイジェスト付き参照（repo:tag@sha256:... または repo@sha256:...）は比較用にリポジトリ部分を正規化する。
	const atIndex = value.indexOf("@");
	const digest = atIndex >= 0 ? value.slice(atIndex) : "";
	const namePart = atIndex >= 0 ? value.slice(0, atIndex) : value;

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
		const containers =
			containerImageIds.get(image.id) ??
			(image.containerCount ? ["Docker"] : []);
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
			if (containers.length) reasons.push(`container:${containers.join(",")}`);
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
			if (isActiveRef || containers.length > 0) {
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
				candidate.untagged &&
				(repo === "" || repo === "moby-dangling")
			) {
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
				labels: {
					"dev.sincromisor.task": taskLabel,
					"dev.sincromisor.ephemeral": labels["dev.sincromisor.ephemeral"],
				},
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
		maxBuffer: 32 * 1024 * 1024,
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
export function collectComposeReferences(projectRoot, execFn = run) {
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
	const sampleExtraEnv = { SINCRO_ENV_DIR: "examples/env" };
	const rootCompose = join(projectRoot, "compose.yml");
	const mediamtxCompose = join(projectRoot, "compose/mediamtx.yml");

	// 全認識器レイアウトの組合せを保護対象に含める。
	for (const layout of RECOGNIZER_LAYOUTS) {
		loadCompose(sampleEnv, [rootCompose], {
			...sampleExtraEnv,
			SINCRO_RECOGNIZER_LAYOUT: layout,
		});
	}
	// 既定の同梱構成に加え、外部推論向けの参照も保護する。
	loadCompose(sampleEnv, [rootCompose], {
		...sampleExtraEnv,
		SINCRO_LLM_ENGINE: "external",
	});
	// 通常構成で使わない合成器の配布タグも削除対象から除く。
	for (const engine of ["chibi", "irodori"]) {
		loadCompose(sampleEnv, [rootCompose], {
			...sampleExtraEnv,
			SINCRO_SYNTHESIZER_ENGINE: engine,
		});
	}
	if (existsSync(mediamtxCompose)) {
		loadCompose(sampleEnv, [rootCompose, mediamtxCompose], sampleExtraEnv);
	}

	// 運用中の .env があれば、その展開結果も保護対象へ加える（設定値は出力しない）。
	const localEnv = join(projectRoot, ".env");
	if (existsSync(localEnv)) {
		// 実際の追加ファイルやプロファイルの保護を欠いたまま削除へ進まない。
		const config = JSON.parse(
			execFn("docker", [
				"compose",
				"--profile",
				"*",
				"config",
				"--format",
				"json",
			]),
		);
		for (const service of Object.values(config.services)) {
			if (service.image) refs.add(normalizeImageRef(service.image));
		}
	}

	return refs;
}

/** 稼働・停止中の全コンテナが参照しているイメージIDを取得する。 */
export function collectContainerImageIds(execFn = run) {
	const rawIds = execFn("docker", ["ps", "-aq"]).trim();
	const map = new Map();
	if (!rawIds) return map;
	const ids = rawIds.split(/\r?\n/).filter(Boolean);
	const inspected = execFn("docker", [
		"inspect",
		"--type",
		"container",
		"--format",
		"{{.Image}} {{.Name}}",
		...ids,
	])
		.trim()
		.split("\n")
		.map((row) => {
			const [Image, Name] = row.split(" ");
			if (!Image || !Name) throw new Error("コンテナ参照を確認できません");
			return { Image, Name };
		});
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
export function collectLocalImages(execFn = run) {
	// containerdではコンテナの.Imageと一覧のインデックスIDが異なる。
	// Engineの参照数は子マニフェストを含む。通常一覧で省かれるタグなしも補完する。
	const counts = new Map();
	for (const filter of [[], ["--filter", "dangling=true"]]) {
		const rows = execFn("docker", [
			"image",
			"ls",
			"--no-trunc",
			"--format",
			"{{.ID}} {{.Containers}}",
			...filter,
		]).trim();
		for (const row of rows.split("\n").filter(Boolean)) {
			const [id, count] = row.split(" ");
			if (!/^sha256:[a-f0-9]{64}$/.test(id) || !/^\d+$/.test(count)) {
				throw new Error("Dockerのイメージ参照数を確認できません");
			}
			counts.set(id, Math.max(counts.get(id) ?? 0, Number(count)));
		}
	}
	const uniqueIds = [...counts.keys()];
	if (!uniqueIds.length) return [];
	const inspected = JSON.parse(
		execFn("docker", ["image", "inspect", ...uniqueIds]),
	);
	if (
		inspected.length !== uniqueIds.length ||
		inspected.some((item) => !counts.has(item.Id))
	)
		throw new Error("イメージ一覧が変わりました");
	return inspected.map((item) => ({
		id: item.Id,
		containerCount: counts.get(item.Id),
		repoTags: item.RepoTags ?? [],
		repoDigests: item.RepoDigests ?? [],
		size: item.Size ?? 0,
		created: item.Created ?? "",
		labels: item.Config?.Labels ?? {},
	}));
}

/**
 * `docker buildx du --verbose` の出力から種別ごとのBuild Cache集計を返す。
 * キャッシュマウント（exec.cachemount）の肥大化を通常レイヤーと切り分けて監視するために使う。
 */
export function parseBuildxDuVerbose(text) {
	const records = [];
	let current = null;
	for (const rawLine of (text ?? "").split(/\r?\n/)) {
		const line = rawLine.trimEnd();
		if (line.startsWith("ID:")) {
			if (current) records.push(current);
			current = {
				id: line.slice("ID:".length).trim(),
				sizeText: "0B",
				sizeBytes: 0,
				type: "unknown",
				reclaimable: false,
				description: "",
				lastUsed: "",
			};
			continue;
		}
		if (!current) continue;
		if (line.startsWith("Size:")) {
			const sizeText = line.slice("Size:".length).trim();
			current.sizeText = sizeText;
			current.sizeBytes = parseSizeBytes(sizeText);
		} else if (line.startsWith("Type:")) {
			current.type = line.slice("Type:".length).trim();
		} else if (line.startsWith("Reclaimable:")) {
			current.reclaimable = line.slice("Reclaimable:".length).trim() === "true";
		} else if (line.startsWith("Description:")) {
			current.description = line.slice("Description:".length).trim();
		} else if (line.startsWith("Last used:")) {
			current.lastUsed = line.slice("Last used:".length).trim();
		}
	}
	if (current) records.push(current);

	const byType = {};
	for (const record of records) {
		const bucket = byType[record.type] ?? { count: 0, sizeBytes: 0 };
		bucket.count += 1;
		bucket.sizeBytes += record.sizeBytes;
		byType[record.type] = bucket;
	}
	const cacheMounts = records
		.filter((r) => r.type === "exec.cachemount")
		.sort((a, b) => b.sizeBytes - a.sizeBytes);
	return {
		totalCount: records.length,
		totalBytes: records.reduce((sum, r) => sum + r.sizeBytes, 0),
		byType,
		cacheMounts,
	};
}

/** `prune-cache` で実行する `docker builder prune` の引数配列を組み立てる。 */
export function buildCachePruneArgs({ cacheType, reservedSpace }) {
	const args = ["builder", "prune", "-f"];
	if (cacheType === "cachemount") {
		args.push("--filter", "type=exec.cachemount");
	}
	if (reservedSpace) {
		args.push(`--reserved-space=${reservedSpace}`);
	}
	return args;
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
function printAuditReport(entries, dfSummary, buildCache) {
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
			const note = item.sharedWithActiveId ? " [現役ID共有: タグ解除のみ]" : "";
			console.log(
				`  - ${item.ref} (${item.shortId}, ${formatBytes(item.size)}) [${item.reasons.join(", ")}]${note}`,
			);
		}
	}

	if (buildCache && buildCache.totalCount > 0) {
		console.log(
			`\n=== Build Cache 種別内訳 (${buildCache.totalCount}件 / 合計: ${formatBytes(buildCache.totalBytes)}) ===`,
		);
		for (const [type, info] of Object.entries(buildCache.byType).sort(
			(a, b) => b[1].sizeBytes - a[1].sizeBytes,
		)) {
			console.log(
				`  - ${type}: ${info.count}件 (${formatBytes(info.sizeBytes)})`,
			);
		}
		if (buildCache.cacheMounts.length) {
			console.log("  [キャッシュマウント上位]");
			for (const mount of buildCache.cacheMounts.slice(0, 5)) {
				console.log(
					`    * ${mount.id.slice(0, 12)} (${mount.sizeText}, last: ${mount.lastUsed || "-"}) ${mount.description}`,
				);
			}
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
	let cacheType = "cachemount";
	let reservedSpace = null;
	const positional = [];

	for (const arg of argv) {
		if (arg === "--json") json = true;
		else if (arg === "--apply") apply = true;
		else if (arg.startsWith("--target="))
			target = arg.slice("--target=".length);
		else if (arg.startsWith("--type=")) cacheType = arg.slice("--type=".length);
		else if (arg.startsWith("--reserved-space="))
			reservedSpace = arg.slice("--reserved-space=".length);
		else if (arg.startsWith("-")) throw new Error(`未対応のオプション: ${arg}`);
		else positional.push(arg);
	}

	if (positional.length > 1) {
		throw new Error(
			"使い方: node scripts/docker-images-audit.mjs [audit|clean|prune-cache] [--target=ephemeral|stale|all] [--type=cachemount|all] [--reserved-space=<サイズ>] [--apply] [--json]",
		);
	}
	if (positional.length === 1) command = positional[0];
	if (!["audit", "clean", "prune-cache"].includes(command)) {
		throw new Error(`未対応のコマンド: ${command}`);
	}
	if (!["ephemeral", "stale", "all"].includes(target)) {
		throw new Error(
			`--target は ephemeral|stale|all を指定してください: ${target}`,
		);
	}
	if (!["cachemount", "all"].includes(cacheType)) {
		throw new Error(
			`--type は cachemount|all を指定してください: ${cacheType}`,
		);
	}
	if (
		reservedSpace !== null &&
		!/^\d+(?:\.\d+)?(?:B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i.test(reservedSpace)
	) {
		throw new Error(
			`--reserved-space の書式が不正です（例: 20GB）: ${reservedSpace}`,
		);
	}
	if (command === "audit" && apply) {
		throw new Error("--apply は clean または prune-cache でのみ指定できます");
	}
	return { command, json, apply, target, cacheType, reservedSpace };
}

/** すべての保護対象とローカルのタグを同じ接続先で再取得する。 */
export function auditImages() {
	const composeRefs = collectComposeReferences(root);
	const dockerfileRefs = collectDockerfileBaseImages(root);
	const containerImageIds = collectContainerImageIds();
	const registries = new Set([
		DEFAULT_REGISTRY,
		...readEnvRegistryHint(join(root, ".env")),
		...readEnvRegistryHint(join(root, "env/advanced.env")),
	]);
	const localImages = collectLocalImages();
	return classifyImages(localImages, {
		composeRefs,
		dockerfileRefs,
		containerImageIds,
		registries,
	});
}

/** CLIの主処理を実行する。 */
function main(options, state) {
	if (options.command === "prune-cache") {
		const args = buildCachePruneArgs(options);
		if (!options.apply) {
			const commandText = `docker ${args.join(" ")}`;
			if (options.json) {
				console.log(
					JSON.stringify(
						{
							mode: "dry-run",
							type: options.cacheType,
							reservedSpace: options.reservedSpace,
							command: commandText,
						},
						null,
						2,
					),
				);
			} else {
				console.log(`=== Build Cache 整理計画 (dry-run) ===\n  ${commandText}`);
				console.log("\n実行するには --apply を付けて再実行してください。");
			}
			return;
		}
		const output = run("docker", args);
		if (options.json) {
			console.log(
				JSON.stringify(
					{
						mode: "apply",
						type: options.cacheType,
						reservedSpace: options.reservedSpace,
						output: output.trim(),
					},
					null,
					2,
				),
			);
		} else {
			console.log(output.trim());
		}
		return;
	}

	const entries = auditImages();
	if (options.command === "audit") {
		let dfSummary = "";
		let buildCache = null;
		try {
			dfSummary = run("docker", ["system", "df"]);
		} catch {
			dfSummary = "";
		}
		try {
			buildCache = parseBuildxDuVerbose(
				run("docker", ["buildx", "du", "--verbose"]),
			);
		} catch {
			buildCache = null;
		}
		if (options.json) {
			console.log(JSON.stringify({ entries, buildCache }, null, 2));
		} else {
			printAuditReport(entries, dfSummary, buildCache);
		}
		return;
	}

	// 明示的な区分整理でも、公開を再開するための履歴と更新確認待ちの旧版を守る。
	const protectedIds = new Set(
		Object.values(state.releases)
			.filter((record) => record.phase !== "published")
			.flatMap((record) => Object.values(record.ids)),
	);
	const targets = selectCleanTargets(entries, options.target).filter(
		(entry) => !protectedIds.has(entry.id) && !state.replaced[entry.id],
	);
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
			const fresh = selectCleanTargets(auditImages(), options.target);
			if (
				!fresh.some(
					(e) => e.id === item.id && e.removeTarget === item.removeTarget,
				)
			) {
				throw new Error("参照が変化したため削除を中止しました");
			}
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
			JSON.stringify(
				{ mode: "apply", target: options.target, results },
				null,
				2,
			),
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
		const options = parseArgs(process.argv.slice(2));
		if (options.command === "audit") main(options);
		else {
			withStorage(({ state }) => main(options, state));
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
