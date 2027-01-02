/** イメージ棚卸しCLI、Dockerfileの構造、インフラテストの登録を確認する。 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
	cacheBudget,
	GiB,
	guardedBuild,
	requiredSpace,
} from "../../docker-capacity.mjs";
import { eligible } from "../../docker-storage.mjs";
import {
	buildCachePruneArgs,
	classifyImages,
	collectComposeReferences,
	collectDockerfileBaseImages,
	collectLocalImages,
	normalizeImageRef,
	parseArgs,
	parseBuildxDuVerbose,
	parseDockerfileBaseImages,
	parseSizeBytes,
	selectCleanTargets,
} from "../../docker-images-audit.mjs";

test("Dockerイメージ参照の暗黙接頭辞とタグを正規化できる", () => {
	assert.equal(normalizeImageRef("ubuntu:24.04"), "ubuntu:24.04");
	assert.equal(
		normalizeImageRef("docker.io/library/ubuntu:24.04"),
		"ubuntu:24.04",
	);
	assert.equal(normalizeImageRef("redis"), "redis:latest");
	assert.equal(
		normalizeImageRef("127.0.0.1:5000/sincro-rtc"),
		"127.0.0.1:5000/sincro-rtc:latest",
	);
	assert.equal(
		normalizeImageRef("ghcr.io/ggml-org/llama.cpp:server-cuda13"),
		"ghcr.io/ggml-org/llama.cpp:server-cuda13",
	);
});

test("Dockerfileからマルチステージエイリアスを除いた基底イメージを抽出する", () => {
	const refs = parseDockerfileBaseImages(`
		# syntax=docker/dockerfile:1
		FROM node:26.12.1 AS builder
		FROM ubuntu:24.04 AS runner
		FROM builder AS ignored
		FROM scratch
	`);
	assert.deepEqual(refs.sort(), ["node:26.12.1", "ubuntu:24.04"]);
});

test("実リポジトリのDockerfileに@sha256:ダイジェスト固定が残っていない", () => {
	const refs = [...collectDockerfileBaseImages(resolve("."))];
	assert(refs.includes("ubuntu:26.04"));
	assert(refs.includes("golang:1.27.5-bookworm"));
	assert(refs.includes("victoriametrics/victoria-logs:v1.56.0"));
	assert(refs.includes("hashicorp/consul:2.1.1"));
	for (const ref of refs) {
		assert(!ref.includes("@sha256:"), `ダイジェスト固定が残存: ${ref}`);
	}
});

test("イメージを active / ephemeral / stale / unrelated に安全に分類し削除対象を絞る", () => {
	const images = [
		{
			id: "sha256:active-rtc",
			repoTags: [
				"ghcr.io/sincromisor/sincro-rtc:latest",
				"local.sincromisor.test/sincro-rtc:task-1",
			],
			repoDigests: [],
			size: 500_000_000,
			labels: {},
		},
		{
			id: "sha256:active-container-only",
			repoTags: ["ghcr.io/sincromisor/vector:0.58.0"],
			repoDigests: [],
			size: 200_000_000,
			labels: {},
		},
		{
			id: "sha256:base-ubuntu",
			repoTags: ["ubuntu:24.04"],
			repoDigests: [],
			size: 80_000_000,
			labels: {},
		},
		{
			id: "sha256:ephemeral-legacy",
			repoTags: ["sincro-task:voicevox"],
			repoDigests: [],
			size: 1_500_000_000,
			labels: {},
		},
		{
			id: "sha256:ephemeral-legacy-ns",
			repoTags: ["sincromisor-custom/sincro-rtc:20261201-abc"],
			repoDigests: [],
			size: 900_000_000,
			labels: {},
		},
		{
			id: "sha256:ephemeral-label",
			repoTags: ["custom/check:v1"],
			repoDigests: [],
			size: 300_000_000,
			labels: {
				"dev.sincromisor.ephemeral": "true",
				"dev.sincromisor.task": "task-123",
			},
		},
		{
			id: "sha256:stale-history",
			repoTags: ["ghcr.io/sincromisor/sincro-rtc:20261018t010203-abcdef012345"],
			repoDigests: [],
			size: 500_000_000,
			labels: {},
		},
		{
			id: "sha256:stale-old-external",
			repoTags: ["hashicorp/consul:2.0.4"],
			repoDigests: [],
			size: 150_000_000,
			labels: {},
		},
		{
			id: "sha256:stale-dangling",
			repoTags: [],
			repoDigests: [],
			size: 400_000_000,
			labels: {},
		},
		{
			id: "sha256:stale-moby-dangling",
			repoTags: [],
			repoDigests: ["moby-dangling@sha256:stale-moby-dangling"],
			size: 500_000_000,
			labels: {},
		},
		{
			id: "sha256:other-project",
			repoTags: ["postgres:16-alpine"],
			repoDigests: [],
			size: 250_000_000,
			labels: {},
		},
	];

	const entries = classifyImages(images, {
		composeRefs: new Set([
			"ghcr.io/sincromisor/sincro-rtc:latest",
			"ghcr.io/sincromisor/vector:0.63.0",
			"hashicorp/consul:2.1.1",
		]),
		dockerfileRefs: new Set(["ubuntu:24.04"]),
		containerImageIds: new Map([
			["sha256:active-container-only", ["sincromisor-vector-1"]],
		]),
		registries: new Set(["ghcr.io/sincromisor"]),
	});

	const byRef = new Map(entries.map((e) => [e.ref, e]));
	assert.equal(
		byRef.get("ghcr.io/sincromisor/sincro-rtc:latest").category,
		"active",
	);
	assert.equal(
		byRef.get("ghcr.io/sincromisor/vector:0.58.0").category,
		"active",
	);
	assert.equal(byRef.get("ubuntu:24.04").category, "active");

	// 現役IDを共有する一時タグは ephemeral 扱いだが、タグ解除のみとして識別される。
	const sharedEphemeral = byRef.get("local.sincromisor.test/sincro-rtc:task-1");
	assert.equal(sharedEphemeral.category, "ephemeral");
	assert.equal(sharedEphemeral.sharedWithActiveId, true);
	assert.equal(sharedEphemeral.removable, true);
	assert.equal(
		sharedEphemeral.removeTarget,
		"local.sincromisor.test/sincro-rtc:task-1",
	);

	assert.equal(byRef.get("sincro-task:voicevox").category, "ephemeral");
	assert.equal(
		byRef.get("sincromisor-custom/sincro-rtc:20261201-abc").category,
		"ephemeral",
	);
	assert.equal(byRef.get("custom/check:v1").category, "ephemeral");
	assert.equal(
		byRef.get("ghcr.io/sincromisor/sincro-rtc:20261018t010203-abcdef012345")
			.category,
		"stale",
	);
	assert.equal(byRef.get("hashicorp/consul:2.0.4").category, "stale");
	assert.equal(byRef.get("<none>:<none>").category, "stale");
	assert.equal(
		byRef.get("moby-dangling@sha256:stale-moby-dangling").category,
		"stale",
	);
	assert.equal(byRef.get("postgres:16-alpine").category, "unrelated");

	const ephemeralTargets = selectCleanTargets(entries, "ephemeral").map(
		(e) => e.removeTarget,
	);
	assert.deepEqual(ephemeralTargets.sort(), [
		"custom/check:v1",
		"local.sincromisor.test/sincro-rtc:task-1",
		"sincro-task:voicevox",
		"sincromisor-custom/sincro-rtc:20261201-abc",
	]);

	const staleTargets = selectCleanTargets(entries, "stale").map(
		(e) => e.removeTarget,
	);
	assert.deepEqual(staleTargets.sort(), [
		"ghcr.io/sincromisor/sincro-rtc:20261018t010203-abcdef012345",
		"hashicorp/consul:2.0.4",
		"sha256:stale-dangling",
		"sha256:stale-moby-dangling",
	]);

	// active と unrelated は all 指定でも削除対象にならない。
	const allTargets = selectCleanTargets(entries, "all").map(
		(e) => e.removeTarget,
	);
	assert(!allTargets.includes("ghcr.io/sincromisor/sincro-rtc:latest"));
	assert(!allTargets.includes("ghcr.io/sincromisor/vector:0.58.0"));
	assert(!allTargets.includes("ubuntu:24.04"));
	assert(!allTargets.includes("postgres:16-alpine"));
});

test("CLI引数の解析と不正オプションの拒否を確認する", () => {
	assert.deepEqual(parseArgs([]), {
		command: "audit",
		json: false,
		apply: false,
		target: "ephemeral",
		cacheType: "cachemount",
		reservedSpace: null,
	});
	assert.deepEqual(parseArgs(["clean", "--target=all", "--apply"]), {
		command: "clean",
		json: false,
		apply: true,
		target: "all",
		cacheType: "cachemount",
		reservedSpace: null,
	});
	assert.deepEqual(
		parseArgs([
			"prune-cache",
			"--type=all",
			"--reserved-space=25GB",
			"--apply",
		]),
		{
			command: "prune-cache",
			json: false,
			apply: true,
			target: "ephemeral",
			cacheType: "all",
			reservedSpace: "25GB",
		},
	);
	assert.throws(() => parseArgs(["audit", "--apply"]));
	assert.throws(() => parseArgs(["clean", "--target=active"]));
	assert.throws(() => parseArgs(["prune-cache", "--type=invalid"]));
	assert.throws(() => parseArgs(["prune-cache", "--reserved-space=invalid"]));
	assert.throws(() => parseArgs(["unknown"]));
	assert.throws(() => parseArgs(["--unknown"]));
});

test("docker buildx du --verbose の出力を種別ごとに集計しprune引数を組み立てる", () => {
	assert.equal(parseSizeBytes("7.862GB"), 7_862_000_000);
	assert.equal(parseSizeBytes("425.9MB"), 425_900_000);
	assert.equal(parseSizeBytes("4.096kB"), 4096);

	const summary = parseBuildxDuVerbose(`
ID:           aaa111
Size:         7.5GB
Type:         exec.cachemount
Reclaimable:  true
Description:  cached mount /opt/sincromisor/.cache/uv
Last used:    2 hours ago

ID:           bbb222
Size:         500MB
Type:         regular
Reclaimable:  true
Description:  pulled from ubuntu:24.04
Last used:    1 day ago
`);
	assert.equal(summary.totalCount, 2);
	assert.equal(summary.totalBytes, 8_000_000_000);
	assert.equal(summary.byType["exec.cachemount"].count, 1);
	assert.equal(summary.byType.regular.count, 1);
	assert.equal(summary.cacheMounts[0].id, "aaa111");

	assert.deepEqual(
		buildCachePruneArgs({ cacheType: "cachemount", reservedSpace: null }),
		["builder", "prune", "-f", "--filter", "type=exec.cachemount"],
	);
	assert.deepEqual(
		buildCachePruneArgs({ cacheType: "all", reservedSpace: "25GB" }),
		["builder", "prune", "-f", "--reserved-space=25GB"],
	);
});

test("インフラテストは用途別ディレクトリに分類され実行入口と一致する", () => {
	const { scripts } = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
	const rootEntries = readdirSync(resolve("scripts/tests"), {
		withFileTypes: true,
	});
	// scripts/tests/ 直下に未分類のテストファイルを置かない。
	const rootTests = rootEntries
		.filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
		.map((entry) => entry.name);
	assert.deepEqual(rootTests, []);

	// 想定外のサブディレクトリ放置を防ぎ、各入口が対応する glob を実行することを確認する。
	const expectedSuites = [
		["test:infra", "unit"],
		["test:infra:compose", "compose"],
		["test:infra:integration", "integration"],
	];
	const actualDirs = rootEntries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
	assert.deepEqual(actualDirs, ["compose", "fixtures", "integration", "unit"]);

	for (const [scriptName, dir] of expectedSuites) {
		const args = scripts[scriptName].trim().split(/\s+/);
		assert.deepEqual(args.slice(0, 2), ["node", "--test"], scriptName);
		const target = `scripts/tests/${dir}/*.test.mjs`;
		assert.deepEqual(
			args.slice(2).filter((arg) => !arg.startsWith("--")),
			[target],
			scriptName,
		);
		const testFiles = readdirSync(resolve(`scripts/tests/${dir}`), {
			withFileTypes: true,
		}).filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"));
		assert(testFiles.length > 0, `${dir} にテストファイルが1件以上必要`);
	}
});

test("Python 7サービスのDockerfileがuv専用キャッシュマウントと最適化構造を満たす", () => {
	const nemo = readFileSync(
		resolve("Docker/speech-recognizer-nemo/Dockerfile"),
		"utf8",
	);
	assert.match(nemo, /FROM rust:\S+ AS tinyasr-assets/);
	assert.match(nemo, /COPY --link --from=builder --chown=1001:1001/);
	assert.match(nemo, /ENV UV_LINK_MODE=copy/);
	assert.match(
		nemo,
		/--mount=type=cache,id=sincro-uv-nemo,target=\$\{SINCRO_USER_DIR\}\/\.cache\/uv,uid=1001,gid=1001/,
	);
	assert(
		!nemo.includes(`target=\${SINCRO_USER_DIR}/.cache,`),
		"広域な ~/.cache マウントを残さない",
	);

	for (const service of [
		"japanese-analyzer",
		"speech-recognizer-cpu",
		"speech-extractor",
		"text-processor",
		"voice-synthesizer",
	]) {
		const content = readFileSync(
			resolve(`Docker/${service}/Dockerfile`),
			"utf8",
		);
		assert.match(content, /ENV UV_LINK_MODE=copy/, service);
		assert.match(
			content,
			/--mount=type=cache,id=sincro-uv-cpu,target=\$\{SINCRO_USER_DIR\}\/\.cache\/uv,uid=1001,gid=1001/,
			service,
		);
		assert(
			!content.includes(`target=\${SINCRO_USER_DIR}/.cache,`),
			`${service}: 広域な ~/.cache マウントを残さない`,
		);
	}

	const analyzer = readFileSync(
		resolve("Docker/japanese-analyzer/Dockerfile"),
		"utf8",
	);
	assert.match(analyzer, /FROM ubuntu:26\.04 AS mecari-builder/);
	assert.match(analyzer, /FROM ubuntu:26\.04 AS runtime/);
	assert.match(analyzer, /COPY --link --from=mecari-builder --chown=1001:1001/);

	const translator = readFileSync(
		resolve("Docker/speech-translator/Dockerfile"),
		"utf8",
	);
	assert.match(translator, /COPY --link --from=builder --chown=1001:1001/);
	assert.match(translator, /ENV UV_LINK_MODE=copy/);
	assert.match(
		translator,
		/--mount=type=cache,id=sincro-uv-translator,target=\$\{SINCRO_USER_DIR\}\/\.cache\/uv,uid=1001,gid=1001/,
	);
	assert(
		!translator.includes(`target=\${SINCRO_USER_DIR}/.cache,`),
		"speech-translator: 広域な ~/.cache マウントを残さない",
	);
});

test("CPU・GPU認識イメージが共通TinyASR資材をビルド時に準備する", () => {
	for (const service of ["speech-recognizer-cpu", "speech-recognizer-nemo"]) {
		const content = readFileSync(
			resolve(`Docker/${service}/Dockerfile`),
			"utf8",
		);
		assert.match(content, /FROM rust:\S+ AS tinyasr-assets/);
		assert.match(content, /RUN sh \/tmp\/build-tinyasr.sh \/opt\/tinyasr/);
		assert.match(
			content,
			/RUN python3 \/tmp\/tinyasr_assets.py \/opt\/tinyasr/,
		);
		assert.match(
			content,
			/COPY (?:--link )?--from=tinyasr-assets --chown=1001:1001/,
		);
		assert.match(
			content,
			/SINCRO_CPU_RECOGNIZER_MODEL_DIR=\/opt\/sincromisor\/models\/tinyasr/,
		);
		assert.doesNotMatch(content, /kodama/);
	}
});

test("Python 7サービスがワークスペースのメタデータを外部依存導入前にまとめて配置する", () => {
	for (const service of [
		"japanese-analyzer",
		"speech-extractor",
		"speech-recognizer-cpu",
		"speech-recognizer-nemo",
		"speech-translator",
		"text-processor",
		"voice-synthesizer",
	]) {
		const content = readFileSync(
			resolve(`Docker/${service}/Dockerfile`),
			"utf8",
		);
		assert.match(content, /^# syntax=docker\/dockerfile:1\n/, service);
		const metadata = content.match(
			/^COPY --parents --chown=\S+ sincromisor-server\/\*\/pyproject\.toml(?: sincromisor-server\/\*\/README\.md)? \S+\/$/m,
		);
		assert.ok(metadata, service);
		const externalSync = content.indexOf(
			"uv sync --locked --no-install-workspace",
		);
		assert.ok(externalSync > metadata.index, service);
		if (["speech-recognizer-nemo", "speech-translator"].includes(service)) {
			assert.doesNotMatch(content.slice(0, externalSync), /README\.md/);
			assert.match(
				content.slice(externalSync),
				/COPY --parents .* README\.md sincromisor-server\/\*\/README\.md/,
			);
		} else assert.match(metadata[0], /README\.md/);
		assert.match(content.slice(0, metadata.index), /\.python-version/, service);
		assert.doesNotMatch(
			content,
			/sincromisor-server\/[^/\s]+\/\.python-version/,
			service,
		);
		assert.doesNotMatch(
			content,
			/sincromisor-server\/(?!\*\/)[^/\s]+\/(?:pyproject\.toml|README\.md)/,
			service,
		);
	}
});

test("インデックスとコンテナのIDが異なっても子マニフェストの参照を保護する", () => {
	const id = "sha256:" + "a".repeat(64);
	const images = collectLocalImages((_, args) =>
		args[1] === "inspect"
			? JSON.stringify([
					{
						Id: id,
						RepoTags: [
							"ghcr.io/sincromisor/voicevox:old",
							"local.sincromisor.test/voicevox:test",
						],
					},
				])
			: id + " 1",
	);
	const entries = classifyImages(images, {
		containerImageIds: new Map([["sha256:other", ["stopped"]]]),
	});
	assert.deepEqual(
		entries.map((e) => e.category),
		["active", "active"],
	);
	assert.deepEqual(selectCleanTargets(entries, "all"), []);
	assert.throws(() => collectLocalImages(() => id + " N/A"));
});

test("共有層と実際の不足を加味してキャッシュの回収目標を決める", () => {
	assert.equal(
		cacheBudget({ shared: 20 * GiB, privateBytes: 60 * GiB, free: 100 * GiB }),
		30 * GiB,
	);
	assert.equal(
		cacheBudget({ shared: 0, privateBytes: 40 * GiB, free: 60 * GiB }),
		20 * GiB,
	);
	assert.equal(
		cacheBudget({ shared: 60 * GiB, privateBytes: 40 * GiB, free: 10 * GiB }),
		15 * GiB,
	);
});

test("容量不足時に実行せず、失敗後の増分も次回の見積もりに使う", () => {
	const state = { growth: {} };
	const samples = [19, 49, 60, 25];
	const storage = { state, free: () => samples.shift() * GiB, save() {} };
	assert.throws(
		() => guardedBuild(storage, "test", false, assert.fail),
		/容量不足/,
	);
	assert.throws(
		() => guardedBuild(storage, "test", true, assert.fail),
		/容量不足/,
	);
	assert.throws(
		() =>
			guardedBuild(storage, "test", true, () => {
				throw new Error("中断");
			}),
		/中断/,
	);
	assert.equal(requiredSpace(true, state.growth.test), 55 * GiB);
});

test("公開完了の記録とIDが一致した履歴または確認済みで猶予を過ぎた旧版だけを選ぶ", () => {
	const tag = "20260101t000000-aaaaaaaaaaaa";
	const ref = "ghcr.io/sincromisor/rtc:" + tag;
	const entry = { category: "stale", removable: true, ref, id: "old" };
	const record = { phase: "published", ids: { [ref]: "old" } };
	const nextRef = "ghcr.io/sincromisor/rtc:latest";
	const state = {
		releases: { [tag]: record },
		replaced: {},
		tags: { [nextRef]: "new" },
	};
	assert(eligible(entry, state));
	for (const other of [
		{ sharedWithActiveId: true },
		{ id: "new" },
		{ category: "active" },
		{ ref: "unrelated:old" },
	])
		assert(!eligible({ ...entry, ...other }, state));
	for (const phase of ["building", "ready", "sending", "kept"]) {
		record.phase = phase;
		assert(!eligible(entry, state));
	}
	record.phase = "superseded";
	record.time = 0;
	assert(!eligible(entry, state, 6 * 86400000));
	assert(eligible(entry, state, 7 * 86400000));
	const old = { ...entry, ref: "<none>:<none>", untagged: true };
	assert(!eligible(old, state));
	state.replaced.old = {
		ref: nextRef,
		nextRef,
		next: "new",
		confirmed: false,
		time: 0,
	};
	assert(!eligible(old, state));
	state.replaced.old.confirmed = true;
	assert(!eligible(old, state, 6 * 86400000));
	assert(eligible(old, state, 7 * 86400000));
	state.tags[nextRef] = "another";
	assert(!eligible(old, state));
});

test("棚卸しはCPUで両モードを提供する配置のイメージも保護する", () => {
	const refs = collectComposeReferences(".", (_cmd, _args, options) => {
		const layout = options?.env.SINCRO_RECOGNIZER_LAYOUT;
		return JSON.stringify({ services: { recognizer: { image: `recognizer:${layout}` } } });
	});
	assert(refs.has("recognizer:cpu-all"));
});

test("棚卸しは同梱と外部の両推論構成を解決する", () => {
	const refs = collectComposeReferences(".", (_cmd, _args, options) => {
		const engine = options?.env.SINCRO_LLM_ENGINE ?? "llama";
		return JSON.stringify({ services: { agent: { image: `agent:${engine}` } } });
	});
	assert.deepEqual(refs, new Set(["agent:llama", "agent:external"]));
});
