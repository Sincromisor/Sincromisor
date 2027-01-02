/** 初期化コンテナと、認識モデル・S3準備の依存境界を確認する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("frontendはログ収集を同梱し、full・backendはモデル初期化とS3準備を待つ", () => {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
		),
	);
	for (const profile of ["full", "frontend", "backend"]) {
		const config = JSON.parse(
			execFileSync(
				"docker",
				[
					"compose",
					"--env-file",
					"examples/compose.env",
					"-f",
					"compose.yml",
					"config",
					"--format",
					"json",
				],
				{
					encoding: "utf8",
					env: {
						...env,
						SINCRO_ENV_DIR: "examples/env",
						COMPOSE_PROFILES: profile,
						SINCRO_CPU_RECOGNIZER_THREADS: "2",
						SINCRO_CPU_RECOGNIZER_BEAM_SIZE: "4",
					},
				},
			),
		);
		const services = config.services;
		if (profile === "frontend") {
			assert.deepEqual(Object.keys(services).sort(), [
				"consul-agent",
				"consul-logging-registrar",
				"log-observer",
				"log-router",
				"sincro-frontend",
				"vector",
			]);
			continue;
		}
		assert(services["service-initializer"]);
		assert.equal(
			services["speech-recognizer"].environment.SINCRO_CPU_RECOGNIZER_THREADS,
			"2",
		);
		assert.equal(
			services["speech-recognizer"].environment.SINCRO_CPU_RECOGNIZER_BEAM_SIZE,
			"4",
		);
		assert.equal(
			services["speech-recognizer"].depends_on["service-initializer"].condition,
			"service_completed_successfully",
		);
		for (const name of ["speech-recognizer", "voice-synthesizer"]) {
			assert.equal(
				services[name].depends_on["s3-bootstrap"].condition,
				"service_completed_successfully",
			);
		}
		assert.deepEqual(
			Object.keys(services["text-processor"].depends_on).sort(),
			["consul-agent", "service-initializer"],
		);
		const cache = services["speech-recognizer"].volumes.find(
			(v) => v.target === "/opt/sincromisor/.cache",
		);
		assert.equal(cache.type, "bind");

		assert(
			services["speech-recognizer"].build.dockerfile.endsWith(
				"speech-recognizer-nemo/Dockerfile",
			),
		);
	}
});
