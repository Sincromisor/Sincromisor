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
					env: { ...process.env, COMPOSE_PROFILES: profile },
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
		for (const name of ["llama-server", "agent-server", "consul-agent-chat"])
			assert.equal(services[name].restart, "unless-stopped");
		assert.equal(
			services["agent-server"].depends_on["consul-agent-chat"].condition,
			"service_healthy",
		);
		const registration = services["consul-agent-chat"].volumes.find(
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
		assert.equal(llama.environment.SINCRO_LLAMA_AUDIO_PROBE, "false");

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

test("SINCRO_LLAMA_IMAGEの上書きがllama-serverとllama-transcriberの両方へ反映される", () => {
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
					COMPOSE_PROFILES: "full,chat",
					SINCRO_RECOGNIZER_LAYOUT: "gemma-chat",
					SINCRO_LLAMA_IMAGE: customImage,
				},
			},
		),
	);
	assert.equal(services["llama-server"].image, customImage);
	assert.equal(services["llama-transcriber"].image, customImage);
});

test("gemma-chatのllama-transcriberも既定のCUDA 13チャネルイメージを使う", () => {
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
					COMPOSE_PROFILES: "full",
					SINCRO_RECOGNIZER_LAYOUT: "gemma-chat",
				},
			},
		),
	);
	assert.equal(
		services["llama-transcriber"].image,
		"ghcr.io/ggml-org/llama.cpp:server-cuda13",
	);
	assert(!services["llama-transcriber"].image.includes("@sha256:"));
});

test("省VRAM推論の既定値とCPUオフロード上書きがllama-server・llama-transcriberへ反映される", () => {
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
					COMPOSE_PROFILES: "full,chat",
					SINCRO_RECOGNIZER_LAYOUT: "gemma-chat",
				},
			},
		),
	);
	for (const name of ["llama-server", "llama-transcriber"]) {
		const svc = defaultConfig.services[name];
		assert.equal(flagValue(svc.command, "--flash-attn"), "on");
		assert.equal(flagValue(svc.command, "--cache-type-k"), "q8_0");
		assert.equal(flagValue(svc.command, "--cache-type-v"), "q8_0");
		assert.equal(flagValue(svc.command, "--batch-size"), "512");
		assert.equal(flagValue(svc.command, "--ubatch-size"), "256");
		assert.equal(flagValue(svc.command, "--n-gpu-layers"), "99");
		assert.equal(svc.environment.SINCRO_LLAMA_NO_KV_OFFLOAD, "false");
		assert.equal(svc.environment.SINCRO_LLAMA_SLEEP_IDLE_SECONDS, "300");
	}
	// gemma-chatの転写契約は維持する。
	const transcriberCmd = defaultConfig.services["llama-transcriber"].command;
	assert.equal(flagValue(transcriberCmd, "--ctx-size"), "4096");
	assert.equal(flagValue(transcriberCmd, "--fit"), "off");
	assert(transcriberCmd.includes("--no-context-shift"));

	// 共通のCPUオフロードとtranscriber専用の上書きを同時に確認する。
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
					COMPOSE_PROFILES: "full,chat",
					SINCRO_RECOGNIZER_LAYOUT: "gemma-chat",
					SINCRO_LLAMA_GPU_LAYERS: "16",
					SINCRO_LLAMA_NO_KV_OFFLOAD: "true",
					SINCRO_LLAMA_SLEEP_IDLE_SECONDS: "0",
					SINCRO_LLAMA_TRANSCRIBER_GPU_LAYERS: "0",
					SINCRO_LLAMA_TRANSCRIBER_NO_KV_OFFLOAD: "false",
				},
			},
		),
	);
	const llama = customConfig.services["llama-server"];
	const transcriber = customConfig.services["llama-transcriber"];
	assert.equal(flagValue(llama.command, "--n-gpu-layers"), "16");
	assert.equal(llama.environment.SINCRO_LLAMA_NO_KV_OFFLOAD, "true");
	assert.equal(llama.environment.SINCRO_LLAMA_SLEEP_IDLE_SECONDS, "0");
	assert.equal(flagValue(transcriber.command, "--n-gpu-layers"), "0");
	assert.equal(transcriber.environment.SINCRO_LLAMA_NO_KV_OFFLOAD, "false");
	assert.equal(transcriber.environment.SINCRO_LLAMA_SLEEP_IDLE_SECONDS, "0");

	// 転写専用設定が空欄の場合は共通設定へ追随する。
	const inheritConfig = JSON.parse(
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
					COMPOSE_PROFILES: "full,chat",
					SINCRO_RECOGNIZER_LAYOUT: "gemma-chat",
					SINCRO_LLAMA_GPU_LAYERS: "12",
					SINCRO_LLAMA_NO_KV_OFFLOAD: "true",
					SINCRO_LLAMA_TRANSCRIBER_GPU_LAYERS: "",
					SINCRO_LLAMA_TRANSCRIBER_NO_KV_OFFLOAD: "",
				},
			},
		),
	);
	assert.equal(
		flagValue(inheritConfig.services["llama-transcriber"].command, "--n-gpu-layers"),
		"12",
	);
	assert.equal(
		inheritConfig.services["llama-transcriber"].environment
			.SINCRO_LLAMA_NO_KV_OFFLOAD,
		"true",
	);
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

		// 既定: --no-kv-offload と --no-mmproj-offload は付与されず --no-mmproj と --sleep-idle-seconds 300 が付く。
		const okDefault = run({});
		assert.equal(okDefault.status, 0, okDefault.stderr);
		const defaultArgs = okDefault.stdout.trim().split("\n");
		assert(defaultArgs.includes("--no-mmproj"));
		assert(!defaultArgs.includes("--no-kv-offload"));
		assert(!defaultArgs.includes("--no-mmproj-offload"));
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

		// NO_KV_OFFLOAD=true かつ GPU_LAYERS=0 かつ AUDIO_PROBE=true で両フラグが付く。
		const okCpuAudio = run({
			SINCRO_LLAMA_MODEL_FILE: "gemma-4-E4B-it-Q4_0.gguf",
			SINCRO_AGENT_LLM_MODEL: "gemma-4-E4B-it",
			SINCRO_LLAMA_AUDIO_PROBE: "true",
			SINCRO_LLAMA_GPU_LAYERS: "0",
			SINCRO_LLAMA_NO_KV_OFFLOAD: "true",
		});
		assert.equal(okCpuAudio.status, 0, okCpuAudio.stderr);
		const cpuAudioArgs = okCpuAudio.stdout.trim().split("\n");
		assert(cpuAudioArgs.includes("--no-kv-offload"));
		assert(cpuAudioArgs.includes("--mmproj"));
		assert(cpuAudioArgs.includes("--no-mmproj-offload"));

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
