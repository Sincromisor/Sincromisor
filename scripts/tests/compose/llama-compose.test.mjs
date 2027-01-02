/** chat専用の起動範囲と、初期化完了を待つ内部API構成を確認する。 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("llama-serverはchat専用でCUDA 13チャネルイメージと読み取り専用モデルを使う", () => {
	for (const profile of ["full", "backend", "rtc", "chat"]) {
		const { services } = JSON.parse(
			execFileSync(
				"docker",
				[
					"compose",
					"--env-file",
					"examples/compose.env",
					"config",
					"--format",
					"json",
				],
				{
					encoding: "utf8",
					env: { ...process.env, SINCRO_ENV_DIR: "examples/env", COMPOSE_PROFILES: profile },
				},
			),
		);
		const llama = services["llama-server"];
		if (profile !== "chat") {
			assert.equal(llama, undefined);
			continue;
		}
		assert.equal(llama.image, "ghcr.io/ggml-org/llama.cpp:server-cuda13");
		assert(!llama.image.includes("@sha256:"));
		for (const name of [
			"llama-server",
			"agent-server",
			"consul-agent",
			"consul-chat-registrar",
		])
			assert.equal(services[name].restart, "unless-stopped");
		assert.equal(
			services["agent-server"].depends_on["consul-agent"].condition,
			"service_healthy",
		);
		assert.equal(
			services["agent-server"].depends_on["consul-chat-registrar"].condition,
			"service_healthy",
		);
		assert.equal(services["agent-server"].environment.SINCRO_LLM_ENGINE, "llama");
		assert.equal(services["agent-server"].depends_on["llama-server"].condition, "service_healthy");
		assert.deepEqual(services["consul-chat-registrar"].command, [
			"/consul/config/agent-server.json",
			"/consul/config/llama-server.json",
		]);
		const registration = services["consul-chat-registrar"].volumes.find(
			(volume) => volume.target === "/consul/config/llama-server.json",
		);
		assert.equal(registration.read_only, true);
		const { service } = JSON.parse(readFileSync(registration.source, "utf8"));
		assert.equal(service.name, "LlamaServer");
		assert.equal(service.address, "llama-server");
		assert.equal(service.check.http, "http://llama-server:8080/health");
		assert.equal(service.check.deregister_critical_service_after, undefined);
		assert.equal(llama.ports, undefined);
		assert.equal(
			llama.command[llama.command.indexOf("--n-gpu-layers") + 1],
			"99",
		);
		assert.deepEqual(llama.deploy.resources.reservations.devices, [
			{ driver: "nvidia", count: 1, capabilities: ["gpu"] },
		]);
		assert.deepEqual(Object.keys(llama.networks), ["sincromisor-net"]);
		const models = llama.volumes.find((mount) => mount.target === "/models");
		assert.equal(models.read_only, true);
		assert.equal(llama.environment.SINCRO_LLAMA_AUDIO_PROBE, undefined);

		assert.equal(
			llama.depends_on["llama-model-initializer"].condition,
			"service_completed_successfully",
		);
		assert.equal(
			services["llama-model-initializer"].volumes.find(
				(mount) => mount.target === "/models",
			).source,
			models.source,
		);
		assert(llama.command.includes("/models/gemma-4-E2B-it-Q4_0.gguf"));
		assert(!llama.command.includes("-hf"));
		assert(llama.healthcheck.test.includes("--fail"));
	}
});

for (const [file, model] of [
	["gemma-4-E4B-it-Q4_0.gguf", "gemma-4-E4B-it"],
	["Qwen3-14B-Q4_K_M.gguf", "Qwen3-14B"],
]) {
	test(`返答モデル${model}の本体とAPI別名を一致させる`, () => {
		const { services } = JSON.parse(
			execFileSync(
				"docker",
				[
					"compose",
					"--env-file",
					"examples/compose.env",
					"config",
					"--format",
					"json",
				],
				{
					encoding: "utf8",
					env: {
						...process.env,
						SINCRO_ENV_DIR: "examples/env",
						COMPOSE_PROFILES: "chat",
						SINCRO_LLAMA_MODEL_FILE: file,
						SINCRO_AGENT_LLM_MODEL: model,
					},
				},
			),
		);
		const llama = services["llama-server"];
		assert(llama.command.includes(`/models/${file}`));
		assert.equal(llama.command[llama.command.indexOf("--alias") + 1], model);
		assert.equal(
			services["llama-model-initializer"].environment.SINCRO_AGENT_LLM_MODEL,
			model,
		);
		assert.equal(
			services["agent-server"].environment.SINCRO_AGENT_LLM_MODEL,
			model,
		);
	});
}

test("SINCRO_LLAMA_IMAGEの上書きがllama-serverへ反映される", () => {
	const customImage = "ghcr.io/ggml-org/llama.cpp:server-cuda13-custom";
	const { services } = JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				"examples/compose.env",
				"config",
				"--format",
				"json",
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					SINCRO_ENV_DIR: "examples/env",
					COMPOSE_PROFILES: "full,chat",
					SINCRO_LLAMA_IMAGE: customImage,
				},
			},
		),
	);
	assert.equal(services["llama-server"].image, customImage);
});

test("省VRAM推論の既定値とCPUオフロード上書きがllama-serverへ反映される", () => {
	const flagValue = (command, flag) => command[command.indexOf(flag) + 1];
	const cleanEnv = { ...process.env };
	for (const key of Object.keys(cleanEnv)) {
		if (key.startsWith("SINCRO_LLAMA_")) delete cleanEnv[key];
	}
	const defaultConfig = JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				"examples/compose.env",
				"config",
				"--format",
				"json",
			],
			{
				encoding: "utf8",
				env: {
					...cleanEnv,
					SINCRO_ENV_DIR: "examples/env",
					COMPOSE_PROFILES: "full,chat",
				},
			},
		),
	);
	const svc = defaultConfig.services["llama-server"];
	assert.equal(flagValue(svc.command, "--flash-attn"), "on");
	assert.equal(flagValue(svc.command, "--cache-type-k"), "q8_0");
	assert.equal(flagValue(svc.command, "--cache-type-v"), "q8_0");
	assert.equal(flagValue(svc.command, "--batch-size"), "512");
	assert.equal(flagValue(svc.command, "--ubatch-size"), "256");
	assert.equal(flagValue(svc.command, "--n-gpu-layers"), "99");
	assert.equal(svc.environment.SINCRO_LLAMA_NO_KV_OFFLOAD, "false");
	assert.equal(svc.environment.SINCRO_LLAMA_SLEEP_IDLE_SECONDS, "300");

	const customConfig = JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				"examples/compose.env",
				"config",
				"--format",
				"json",
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					SINCRO_ENV_DIR: "examples/env",
					COMPOSE_PROFILES: "full,chat",
					SINCRO_LLAMA_GPU_LAYERS: "16",
					SINCRO_LLAMA_NO_KV_OFFLOAD: "true",
					SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "0",
				},
			},
		),
	);
	const llama = customConfig.services["llama-server"];
	assert.equal(flagValue(llama.command, "--n-gpu-layers"), "16");
	assert.equal(llama.environment.SINCRO_LLAMA_NO_KV_OFFLOAD, "true");
	assert.equal(llama.environment.SINCRO_LLAMA_SLEEP_IDLE_SECONDS, "0");
});

test("start-llama.shが不正値を拒否し条件付きフラグを組み立てる", () => {
	const dir = mkdtempSync(join(tmpdir(), "start-llama-test-"));
	try {
		const fakeBin = join(dir, "fake-llama-server");
		writeFileSync(
			fakeBin,
			'#!/bin/sh\nfor arg in "$@"; do printf "%s\\n" "$arg"; done\n',
			"utf8",
		);
		chmodSync(fakeBin, 0o755);

		const script = readFileSync("Docker/logging/start-llama.sh", "utf8")
			.replace(
				". /model-assets.sh",
				`. "${join(process.cwd(), "Docker/service-initializer/model-assets.sh")}"`,
			)
			.replaceAll("/app/llama-server", `"${fakeBin}"`);
		const scriptPath = join(dir, "start-llama.sh");
		writeFileSync(scriptPath, script, "utf8");

		const run = (env, args = ["--host", "0.0.0.0"]) =>
			spawnSync("sh", [scriptPath, ...args], {
				encoding: "utf8",
				env: { PATH: process.env.PATH, ...env },
			});

		// 既定: --no-kv-offload は付与されず --no-mmproj と --sleep-idle-seconds 300 が付く。
		const okDefault = run({});
		assert.equal(okDefault.status, 0, okDefault.stderr);
		const defaultArgs = okDefault.stdout.trim().split("\n");
		assert(defaultArgs.includes("--no-mmproj"));
		assert(!defaultArgs.includes("--no-kv-offload"));
		assert.equal(
			defaultArgs[defaultArgs.indexOf("--sleep-idle-seconds") + 1],
			"300",
		);

		// SLEEP_IDLE_SECONDS=0 のときは --sleep-idle-seconds を付与しない。
		const okNoSleep = run({ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "0" });
		assert.equal(okNoSleep.status, 0, okNoSleep.stderr);
		const noSleepArgs = okNoSleep.stdout.trim().split("\n");
		assert(!noSleepArgs.includes("--sleep-idle-seconds"));

		// 正の秒数を指定した場合はそのまま --sleep-idle-seconds へ渡す。
		const okCustomSleep = run({ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "60" });
		assert.equal(okCustomSleep.status, 0, okCustomSleep.stderr);
		const customSleepArgs = okCustomSleep.stdout.trim().split("\n");
		assert.equal(
			customSleepArgs[customSleepArgs.indexOf("--sleep-idle-seconds") + 1],
			"60",
		);

		// NO_KV_OFFLOAD=true かつ GPU_LAYERS=0 でも --no-mmproj と --no-kv-offload が付く。
		const okCpuOffload = run({
			SINCRO_LLAMA_MODEL_FILE: "gemma-4-E4B-it-Q4_0.gguf",
			SINCRO_AGENT_LLM_MODEL: "gemma-4-E4B-it",
			SINCRO_LLAMA_GPU_LAYERS: "0",
			SINCRO_LLAMA_NO_KV_OFFLOAD: "true",
		});
		assert.equal(okCpuOffload.status, 0, okCpuOffload.stderr);
		const cpuOffloadArgs = okCpuOffload.stdout.trim().split("\n");
		assert(cpuOffloadArgs.includes("--no-kv-offload"));
		assert(cpuOffloadArgs.includes("--no-mmproj"));
		assert(!cpuOffloadArgs.includes("--mmproj"));

		// Flash Attention off + 非量子化 V キャッシュ(f16) は許可される。
		const okFaOff = run({
			SINCRO_LLAMA_FLASH_ATTN: "off",
			SINCRO_LLAMA_CACHE_TYPE_V: "f16",
		});
		assert.equal(okFaOff.status, 0, okFaOff.stderr);

		// 不正値と非互換な組み合わせは configuration_invalid で拒否される。
		for (const invalidEnv of [
			{ SINCRO_LLAMA_FLASH_ATTN: "invalid" },
			{ SINCRO_LLAMA_FLASH_ATTN: "" },
			{ SINCRO_LLAMA_FLASH_ATTN: "off" },
			{ SINCRO_LLAMA_CACHE_TYPE_K: "int2" },
			{ SINCRO_LLAMA_CACHE_TYPE_V: "" },
			{ SINCRO_LLAMA_BATCH_SIZE: "0" },
			{ SINCRO_LLAMA_BATCH_SIZE: "999999999999999999999999" },
			{ SINCRO_LLAMA_UBATCH_SIZE: "-1" },
			{ SINCRO_LLAMA_BATCH_SIZE: "128", SINCRO_LLAMA_UBATCH_SIZE: "256" },
			{ SINCRO_LLAMA_GPU_LAYERS: "-1" },
			{ SINCRO_LLAMA_GPU_LAYERS: "999999999999999999999999" },
			{ SINCRO_LLAMA_NO_KV_OFFLOAD: "yes" },
			{ SINCRO_LLAMA_NO_KV_OFFLOAD: "" },
			{ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "" },
			{ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "-1" },
			{ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "abc" },
			{ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "86401" },
			{ SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "999999999999999999999999" },
			{ SINCRO_LOG_CONVERSATION_ENABLED: "maybe" },
		]) {
			const res = run(invalidEnv);
			assert.notEqual(
				res.status,
				0,
				`expected failure for ${JSON.stringify(invalidEnv)}`,
			);
			assert(
				res.stderr.includes("configuration_invalid"),
				`expected configuration_invalid for ${JSON.stringify(invalidEnv)}: ${res.stderr}`,
			);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("外部推論では同梱モデルの取得・起動・登録を省き会話用キーをAgentServerだけに渡す", () => {
	for (const profile of ["full,chat", "backend,chat", "chat"]) {
		const { services } = JSON.parse(execFileSync("docker", [
			"compose", "--env-file", "examples/compose.env", "config", "--format", "json",
		], {
			encoding: "utf8",
			env: {
				...process.env, SINCRO_ENV_DIR: "examples/env", COMPOSE_PROFILES: profile,
				SINCRO_LLM_ENGINE: "external", SINCRO_AGENT_LLM_API_KEY: "test-only",
				SINCRO_AGENT_LLM_URL: "https://example.test/v1",
			},
		}));
		assert(!services["llama-server"] && !services["llama-model-initializer"]);
		const agent = services["agent-server"];
		assert(!agent.depends_on["llama-server"]);
		assert(agent.extra_hosts.includes("host.docker.internal=host-gateway"));
		assert.equal(agent.environment.SINCRO_LLM_ENGINE, "external");
		assert.equal(agent.environment.SINCRO_AGENT_LLM_URL, "https://example.test/v1");
		assert.equal(agent.environment.SINCRO_AGENT_LLM_API_KEY, "test-only");
		for (const service of Object.values(services)) {
			if (service !== agent) assert.equal(service.environment?.SINCRO_AGENT_LLM_API_KEY, undefined);
		}
		const registrar = services["consul-chat-registrar"];
		assert.deepEqual(registrar.command, ["/consul/config/agent-server.json"]);
		assert(!registrar.volumes.some((v) => v.target.endsWith("llama-server.json")));
		if (profile !== "chat") assert.equal(services.bandog.environment.SINCRO_LLM_ENGINE, "external");
	}
});
