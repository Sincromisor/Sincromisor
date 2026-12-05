/** chat専用の起動範囲と、初期化完了を待つ内部API構成を確認する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
