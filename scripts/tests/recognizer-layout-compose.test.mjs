/** 配置の選択が、ホスト役割と分散設定を重ねても起動・探索・監視へ一致して届くことを検査する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const cleanEnv = Object.fromEntries(
	Object.entries(process.env).filter(
		([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
	),
);
for (const layout of ["current", "cpu-chat", "hybrid", "gemma-chat"]) {
	test(`認識器配置 ${layout} の選択を各ホスト役割で維持する`, () => {
		for (const profile of [
			"full,chat",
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
								COMPOSE_PROFILES: profile,
								SINCRO_RECOGNIZER_LAYOUT: layout,
								SINCRO_CONSUL_PUBLISH_HOST: "192.0.2.10",
							},
						},
					),
				);
				const s = result.services;
				const backend = profile.startsWith("full") || profile === "backend";
				for (const [name, enabled] of [
					["speech-recognizer", ["current", "hybrid"].includes(layout)],
					["speech-recognizer-cpu", ["cpu-chat", "hybrid"].includes(layout)],
					["speech-recognizer-gemma", layout === "gemma-chat"],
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
					if (name.endsWith("-cpu")) {
						assert(!s[name].deploy?.resources?.reservations?.devices);
						assert(
							!s[name].volumes.some((v) =>
								v.target.startsWith("/opt/sincromisor/models"),
							),
						);
						assert.equal(
							s[name].environment.SINCRO_CONSUL_AGENT_HOST,
							"consul-agent-recognizer-cpu",
						);
						if (distributed)
							assert(
								s[name].ports.some(
									(p) => String(p.published) === "8006" && p.target === 8003,
								),
							);
					}
				}
				assert.equal(
					Boolean(s["consul-agent-recognizer"]),
					backend && ["current", "hybrid"].includes(layout),
				);
				assert.equal(
					Boolean(s["consul-agent-recognizer-cpu"]),
					backend && ["cpu-chat", "hybrid"].includes(layout),
				);
				for (const name of [
					"consul-agent-recognizer-gemma",
					"llama-transcriber",
					"transcriber-model-initializer",
				])
					assert.equal(Boolean(s[name]), backend && layout === "gemma-chat");
				if (s["llama-transcriber"]) {
					const transcriber = s["llama-transcriber"];
					assert(transcriber.command.includes("--no-context-shift"));
					assert(
						transcriber.command.includes("/models/gemma-4-E4B-it-Q4_0.gguf"),
					);
					assert.equal(
						transcriber.environment.SINCRO_AGENT_LLM_MODEL,
						"gemma-4-E4B-it",
					);
					assert.equal(
						transcriber.environment.SINCRO_LLAMA_AUDIO_PROBE,
						"true",
					);
				}
				if (backend)
					for (const name of [
						"speech-extractor",
						"voice-synthesizer",
						"text-processor",
						"s3-bootstrap",
						"service-initializer",
					])
						assert(s[name], name);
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
					COMPOSE_PROFILES: "full,chat",
					SINCRO_RECOGNIZER_LAYOUT: "cpu-chat",
					SINCRO_CPU_RECOGNIZER_PORT: "9003",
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
});

// Gemmaの待受変更は死活確認と分散公開先の両方へ伝える。
test("Gemmaの独自待受ポートを接続と監視へ反映する", () => {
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
					COMPOSE_PROFILES: "full,chat",
					SINCRO_RECOGNIZER_LAYOUT: "gemma-chat",
					SINCRO_GEMMA_RECOGNIZER_PORT: "9003",
					SINCRO_GEMMA_RECOGNIZER_PUBLIC_BIND_HOST: "192.0.2.10",
					SINCRO_GEMMA_RECOGNIZER_PUBLIC_BIND_PORT: "8007",
					SINCRO_CONSUL_PUBLISH_HOST: "192.0.2.10",
				},
			},
		),
	);
	const cpu = services["speech-recognizer-gemma"];
	assert(
		cpu.healthcheck.test.includes(
			"http://localhost:9003/api/v1/SpeechRecognizerGemma/statuses",
		),
	);
	assert(
		cpu.ports.some(
			(port) => port.target === 9003 && String(port.published) === "8007",
		),
	);
	assert.equal(cpu.environment.SINCRO_RECOGNIZER_PUBLIC_BIND_PORT, "8007");
});
