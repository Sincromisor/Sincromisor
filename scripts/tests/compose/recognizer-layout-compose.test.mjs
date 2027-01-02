/** 配置の選択が、ホスト役割と分散設定を重ねても起動・探索・監視へ一致して届くことを検査する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const cleanEnv = Object.fromEntries(
	Object.entries(process.env).filter(
		([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
	),
);
for (const layout of ["current", "cpu-chat", "cpu-sincro", "cpu-all"]) {
	test(`認識器配置 ${layout} の選択を各ホスト役割で維持する`, () => {
		for (const profile of [
			"full,chat",
			"full",
			"backend",
			"frontend",
			"rtc",
			"chat",
			"external",
		]) {
			for (const distributed of [false, true]) {
				const result = JSON.parse(
					execFileSync(
						"docker",
						[
							"compose",
							"--env-file",
							"examples/compose.env",
							"-f",
							"compose.yml",
							...(distributed ? ["-f", "compose/distributed.yml"] : []),
							"config",
							"--format",
							"json",
						],
						{
							encoding: "utf8",
							env: {
								...cleanEnv,
								SINCRO_ENV_DIR: "examples/env",
								COMPOSE_PROFILES: profile,
								SINCRO_RECOGNIZER_LAYOUT: layout,
								SINCRO_CONSUL_PUBLISH_HOST: "192.0.2.10",
							},
						},
					),
				);
				const s = result.services;
				const backend = profile.startsWith("full") || profile === "backend";
				if (profile === "full" || profile === "backend") {
					assert(!s["agent-server"]);
					assert(!s["llama-server"]);
				}
				for (const [name, enabled] of [
					["speech-recognizer", layout === "current"],
					["speech-recognizer-cpu", layout !== "current"],
				]) {
					assert.equal(
						Boolean(s[name]),
						backend && enabled,
						`${profile} ${name}`,
					);
					if (!s[name]) continue;
					assert.equal(
						s[name].depends_on["s3-bootstrap"].condition,
						"service_completed_successfully",
					);
					assert.equal(
						s[name].environment.SINCRO_CPU_RECOGNIZER_MODEL_DIR,
						"/opt/sincromisor/models/tinyasr",
					);
					assert.equal(s[name].environment.SINCRO_CPU_RECOGNIZER_THREADS, "1");
					assert.equal(
						s[name].environment.SINCRO_CPU_RECOGNIZER_BEAM_SIZE,
						"1",
					);
					if (name.endsWith("-cpu")) {
						assert(!s[name].deploy?.resources?.reservations?.devices);
						assert(
							!s[name].volumes.some((v) =>
								v.target.startsWith("/opt/sincromisor/models"),
							),
						);
						assert.equal(
							s[name].environment.SINCRO_CONSUL_AGENT_HOST,
							"consul-agent",
						);
						if (distributed)
							assert(
								s[name].ports.some(
									(p) => String(p.published) === "8006" && p.target === 8003,
								),
							);
					}
				}
				assert.equal(Boolean(s["consul-agent"]), true);
				assert.equal(s["consul-agent-recognizer"], undefined);
				assert.equal(s["consul-agent-recognizer-cpu"], undefined);
				if (backend) {
					for (const name of [
						"speech-extractor",
						"voice-synthesizer",
						"japanese-analyzer",
						"text-processor",
						"s3-bootstrap",
						"service-initializer",
					])
						assert(s[name], name);
					assert(
						!(s["japanese-analyzer"].volumes ?? []).some(
							(v) => v.target === "/opt/mecari",
						),
						"japanese-analyzerに空の/opt/mecariバインドを重ねない",
					);
				}
				if (s.bandog)
					assert.equal(s.bandog.environment.SINCRO_RECOGNIZER_LAYOUT, layout);
				if (s["sincro-rtc"]) assert(s["sincro-rtc"].command.includes(layout));
			}
		}
	});
}

// CPUの待受変更は死活確認と分散公開先の両方へ伝える。
test("CPUの独自待受ポートを接続と監視へ反映する", () => {
	const { services } = JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				"examples/compose.env",
				"-f",
				"compose.yml",
				"-f",
				"compose/distributed.yml",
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
					SINCRO_RECOGNIZER_LAYOUT: "cpu-chat",
					SINCRO_CPU_RECOGNIZER_PORT: "9003",
					SINCRO_CPU_RECOGNIZER_THREADS: "2",
					SINCRO_CPU_RECOGNIZER_BEAM_SIZE: "4",
					SINCRO_CPU_RECOGNIZER_PUBLIC_BIND_HOST: "192.0.2.10",
					SINCRO_CPU_RECOGNIZER_PUBLIC_BIND_PORT: "8006",
					SINCRO_CONSUL_PUBLISH_HOST: "192.0.2.10",
				},
			},
		),
	);
	const cpu = services["speech-recognizer-cpu"];
	assert(
		cpu.healthcheck.test.includes(
			"http://localhost:9003/api/v1/SpeechRecognizerCPU/statuses",
		),
	);
	assert(
		cpu.ports.some(
			(port) => port.target === 9003 && String(port.published) === "8006",
		),
	);
	assert.equal(cpu.environment.SINCRO_RECOGNIZER_PUBLIC_BIND_PORT, "8006");
	assert.equal(cpu.environment.SINCRO_CPU_RECOGNIZER_THREADS, "2");
	assert.equal(cpu.environment.SINCRO_CPU_RECOGNIZER_BEAM_SIZE, "4");
});

/** 保存を使わない側に認証情報や初期化待ちが残ると、保存先を省いた構成は起動できない。 */
test("保存先を必要とするサービスだけに認証と初期化を配線する", () => {
	for (const [storage, cache] of [
		["off", "off"],
		["s3", "off"],
		["local", "short"],
		["both", "all"],
	]) {
		const { services } = JSON.parse(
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
						...cleanEnv,
						SINCRO_ENV_DIR: "examples/env",
						COMPOSE_PROFILES: "full",
						SINCRO_RECOGNIZER_LAYOUT: "cpu-sincro",
						SINCRO_RECOGNIZER_STORAGE: storage,
						SINCRO_SYNTHESIZER_CACHE_POLICY: cache,
					},
				},
			),
		);
		const asr = ["s3", "both"].includes(storage);
		const tts = cache !== "off";
		for (const service of [
			"sincro-s3",
			"s3-bootstrap",
			"consul-s3-registrar",
			"s3-credential-initializer",
		])
			assert.equal(Boolean(services[service]), asr || tts);
		assert.equal(Boolean(services["sincro-redis"]), tts);
		for (const [name, usesS3] of [
			["speech-recognizer-cpu", asr],
			["voice-synthesizer", tts],
		]) {
			const service = services[name];
			assert.equal(Boolean(service.depends_on["s3-bootstrap"]), usesS3);
			assert.equal(Boolean(service.entrypoint), usesS3);
			assert.equal("SINCRO_S3_SECRET_KEY" in service.environment, usesS3);
			assert.equal(
				(service.volumes ?? []).some((v) => v.source === "s3-auth"),
				usesS3,
			);
		}
		assert.equal(
			services["speech-recognizer-cpu"].volumes.some(
				(v) => v.source === "recognition-audio",
			),
			["local", "both"].includes(storage),
		);
		assert.equal(
			services.bandog.environment.SINCRO_RECOGNIZER_STORAGE,
			storage,
		);
		assert.equal(
			services.bandog.environment.SINCRO_SYNTHESIZER_CACHE_POLICY,
			cache,
		);
	}
});

test("RTC、合成サービス、監視、配布イメージが同じ合成方式を使う", () => {
	for (const engine of ["voicevox", "irodori", "chibi"]) {
		const { services: s } = JSON.parse(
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
						...cleanEnv,
						SINCRO_ENV_DIR: "examples/env",
						COMPOSE_PROFILES: "full",
						SINCRO_SYNTHESIZER_CACHE_POLICY: "off",
						SINCRO_SYNTHESIZER_ENGINE: engine,
					},
				},
			),
		);
		const vv = engine === "voicevox";
		const v = s["voice-synthesizer"];
		assert.equal(Boolean(s["sincro-voicevox"]), vv);
		assert.equal(Boolean(s["japanese-analyzer"]), vv);
		assert.equal(Boolean(v.depends_on["sincro-voicevox"]), vv);
		assert.equal(v.environment.SINCRO_SYNTHESIZER_ENGINE, engine);
		assert.equal(s.bandog.environment.SINCRO_SYNTHESIZER_ENGINE, engine);
		const command = s["sincro-rtc"].command;
		assert.equal(command[command.indexOf("--synthesizer-engine") + 1], engine);
		assert.equal(v.build.target ?? "voicevox", engine);
		assert.equal(
			v.image,
			`ghcr.io/sincromisor/voice-synthesizer${vv ? "" : `-${engine}`}:latest`,
		);
		assert.equal(
			(v.volumes ?? []).some(
				(m) => m.target === "/opt/irodori-cache" && m.read_only,
			),
			engine === "irodori",
		);
	}
});

test("軽量構成の配布例だけでシンクロの音声経路を起動できる", () => {
	for (const engine of ["chibi", "irodori"]) {
		const { services } = JSON.parse(
			execFileSync(
				"docker",
				[
					"compose",
					"--env-file",
					"examples/sincro-lite.env",
					"config",
					"--format",
					"json",
				],
				{
					encoding: "utf8",
					env: {
						...cleanEnv,
						SINCRO_ENV_DIR: "examples/env",
						...(engine === "irodori"
							? { SINCRO_SYNTHESIZER_ENGINE: engine }
							: {}),
					},
				},
			),
		);
		assert.deepEqual(Object.keys(services).sort(), [
			"consul-agent",
			"service-initializer",
			"sincro-consul-server",
			"sincro-frontend",
			"sincro-rtc",
			"speech-extractor",
			"speech-recognizer-cpu",
			"text-processor",
			"voice-synthesizer",
		]);
		for (const service of Object.values(services)) {
			assert.equal(service.logging.driver, "local");
			assert(!service.logging.options?.["fluentd-address"]);
			assert(!service.deploy?.resources?.reservations?.devices);
		}
		const command = services["sincro-rtc"].command;
		for (const [opt, value] of [
			["--recognizer-layout", "cpu-sincro"],
			["--translate-mode", "off"],
			["--max-sessions", "1"],
			["--synthesizer-engine", engine],
		])
			assert.equal(command[command.indexOf(opt) + 1], value);
		const cpu = services["speech-recognizer-cpu"].environment;
		assert.equal(cpu.SINCRO_CPU_RECOGNIZER_BEAM_SIZE, "1");
		assert.equal(cpu.SINCRO_CPU_RECOGNIZER_THREADS, "1");
		assert.equal(cpu.SINCRO_RECOGNIZER_STORAGE, "off");
		assert.equal(
			services["voice-synthesizer"].environment.SINCRO_SYNTHESIZER_CACHE_POLICY,
			"off",
		);
		assert.equal(
			services["text-processor"].environment.SINCRO_PROCESSOR_SEGMENTATION,
			"punctuation",
		);
	}
});
