/** 選択した担当機能と保存先だけが管理ネットワークに参加することを確認する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const ip = "192.0.2.7";
function services(profiles, options = {}, member = true) {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
		),
	);
	const files = ["compose.yml", "compose/distributed.yml"];
	if (member)
		files.push(
			"compose/distributed-member.yml",
			"compose/distributed-remote-s3.yml",
		);
	return JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				"examples/compose.env",
				...files.flatMap((f) => ["-f", f]),
				"config",
				"--format",
				"json",
			],
			{
				env: {
					...env,
					SINCRO_ENV_DIR: "examples/env",
					COMPOSE_PROFILES: profiles,
					SINCRO_CONSUL_PUBLISH_HOST: ip,
					SINCRO_S3_PUBLIC_BIND_HOST: ip,
					...options,
				},
			},
		),
	).services;
}
for (const [profile, name] of Object.entries({
	extractor: "speech-extractor",
	recognizer: "speech-recognizer",
	processor: "text-processor",
	synthesizer: "voice-synthesizer",
	analyzer: "japanese-analyzer",
	translate: "speech-translator",
	rtc: "sincro-rtc",
	backend: "text-processor",
})) {
	test("子ノードの単独起動 " + profile, () => {
		const s = services(profile);
		for (const key of [name, "consul-agent", "vector", "log-observer"])
			assert(s[key], key);
		for (const key of [
			"sincro-consul-server",
			"bandog",
			"sincro-s3",
			"s3-bootstrap",
			"seaweed-master",
		])
			assert(!s[key], key);
		assert.equal(
			!!s["speech-recognizer"],
			["backend", "recognizer"].includes(profile),
		);
		assert.equal(
			!!s["voice-synthesizer"],
			["backend", "synthesizer"].includes(profile),
		);
		if (profile === "synthesizer") {
			assert(
				s["sincro-voicevox"] && s["japanese-analyzer"] && s["sincro-redis"],
			);
			assert(!s["sincro-redis"].ports);
		}
	});
}
test("CPU 認識と軽量合成を併用しても短文キャッシュだけを同居させる", () => {
	const s = services("recognizer,synthesizer", {
		SINCRO_RECOGNIZER_LAYOUT: "cpu-all",
		SINCRO_SYNTHESIZER_ENGINE: "chibi",
		SINCRO_SYNTHESIZER_CACHE_POLICY: "short",
	});
	assert(s["speech-recognizer-cpu"] && s["sincro-redis"]);
	assert(
		!s["speech-recognizer"] &&
			!s["sincro-voicevox"] &&
			!s["japanese-analyzer"] &&
			!s["sincro-s3"],
	);
});
test("親が音声処理を担当しなくても S3 のみを管理 IP に登録・公開できる", () => {
	const s = services("primary,s3,logs", {}, false);
	assert(s.bandog && s["sincro-consul-server"]);
	assert.equal(s["consul-s3-registrar"].environment.SERVICE_ADDRESS, ip);
	const [port] = s["sincro-s3"].ports;
	assert.equal(port.host_ip, ip);
	assert.equal(port.published, "8333");
	for (const name of ["seaweed-master", "seaweed-volume", "seaweed-filer"]) {
		assert(!s[name].ports);
		assert.deepEqual(Object.keys(s[name].networks), ["s3-internal-net"]);
	}
});
