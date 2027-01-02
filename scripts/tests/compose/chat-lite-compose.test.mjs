/** 配布例だけで両モードの音声経路が揃い、中央監視や同梱 LLM に依存しないことを確認する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

function chatLite(extra = {}) {
	const clean = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
		),
	);
	const output = execFileSync(
		"docker",
		[
			"compose",
			"--env-file",
			"examples/chat-lite.env",
			"config",
			"--format",
			"json",
		],
		{
			encoding: "utf8",
			env: { ...clean, SINCRO_ENV_DIR: "examples/env", ...extra },
		},
	);
	return JSON.parse(output).services;
}

test("chat-lite は初期化 1 件と常駐 9 件で構成し、全サービスがローカルにログを残す", () => {
	const services = chatLite();
	assert.deepEqual(Object.keys(services).sort(), [
		"agent-server",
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
		assert.deepEqual(service.logging, { driver: "local" });
		assert(!service.deploy?.resources?.reservations?.devices);
	}
	const agent = services["agent-server"];
	assert.deepEqual(Object.keys(agent.depends_on).sort(), [
		"consul-agent",
		"service-initializer",
	]);
	assert.equal(
		agent.depends_on["service-initializer"].condition,
		"service_completed_successfully",
	);
	assert(agent.extra_hosts.includes("host.docker.internal=host-gateway"));
	assert.equal(agent.environment.SINCRO_LLM_ENGINE, "external");
	assert.equal(agent.environment.NODE_OPTIONS, "--max-old-space-size=256");
	assert.equal(agent.ports[0].host_ip, "127.0.0.1");
	assert.equal(agent.ports[0].published, "4111");
	const override = chatLite({
		SINCRO_AGENT_NODE_OPTIONS: "--max-old-space-size=384",
	});
	assert.equal(
		override["agent-server"].environment.NODE_OPTIONS,
		"--max-old-space-size=384",
	);
});

test("chat-lite は一人向けにCPU認識と句読点分割を使い、保存・キャッシュ・本文ログを無効にする", () => {
	const s = chatLite();
	const command = s["sincro-rtc"].command;
	for (const [flag, value] of [
		["--recognizer-layout", "cpu-all"],
		["--synthesizer-engine", "chibi"],
		["--translate-mode", "off"],
		["--max-sessions", "1"],
	]) {
		assert(command.includes(flag));
		assert.equal(command[command.indexOf(flag) + 1], value);
	}
	const cpu = s["speech-recognizer-cpu"].environment;
	assert.equal(cpu.SINCRO_CPU_RECOGNIZER_THREADS, "1");
	assert.equal(cpu.SINCRO_CPU_RECOGNIZER_BEAM_SIZE, "1");
	assert.equal(cpu.SINCRO_RECOGNIZER_STORAGE, "off");
	const processor = s["text-processor"].environment;
	assert.equal(processor.SINCRO_PROCESSOR_SEGMENTATION, "punctuation");
	assert.equal(
		processor.SINCRO_PROCESSOR_MASTRA_URL,
		"http://agent-server:4111",
	);
	const voice = s["voice-synthesizer"].environment;
	assert.equal(voice.SINCRO_SYNTHESIZER_CACHE_POLICY, "off");
	assert.equal(voice.SINCRO_LOG_SYNTHESIS_ENABLED, "false");
	for (const name of [
		"agent-server",
		"speech-extractor",
		"speech-recognizer-cpu",
		"text-processor",
		"voice-synthesizer",
	]) {
		assert.equal(s[name].environment.SINCRO_LOG_CONVERSATION_ENABLED, "false");
	}
});
