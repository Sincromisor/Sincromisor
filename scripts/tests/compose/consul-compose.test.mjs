/** 標準・分散配置・管理用の公開境界を、実際に結合したCompose出力で固定する。 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const managementHost = "192.0.2.10";

/** 実環境のCompose選択・広告先を混ぜず、配布用設定と指定した追加ファイルを検査する。 */
function config(profile, overlays = [], overrides = {}) {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
		),
	);
	return JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				"examples/compose.env",
				"-f",
				"compose.yml",
				...overlays.flatMap((name) => ["-f", `compose/${name}.yml`]),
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
					SINCRO_CONSUL_PUBLISH_HOST: managementHost,
					...overrides,
				},
			},
		),
	).services;
}

function ports(services) {
	return Object.entries(services)
		.flatMap(([name, service]) =>
			(service.ports ?? []).map(
				(port) =>
					`${name} ${port.host_ip ?? "*"}:${port.published}:${port.target}/${port.protocol}`,
			),
		)
		.sort();
}

test("標準fullはWeb・RTCを含めループバックに限定し、明示設定で外部バインドへ広げられる", () => {
	const full = config("full");
	assert.deepEqual(ports(full), [
		"sincro-frontend 127.0.0.1:8086:80/tcp",
		"sincro-rtc 127.0.0.1:3479:3479/udp",
		"vector 127.0.0.1:24224:24224/tcp",
		"victoria-logs 127.0.0.1:9428:9428/tcp",
	]);
	for (const service of Object.values(full)) {
		if (service.build) {
			assert.equal(service.pull_policy, "missing");
		}
	}
	const exposed = config("full", [], {
		SINCRO_FRONTEND_BIND_HOST: managementHost,
		SINCRO_PION_MEDIA_BIND_HOST: "0.0.0.0",
	});
	assert.deepEqual(ports(exposed), [
		`sincro-frontend ${managementHost}:8086:80/tcp`,
		"sincro-rtc 0.0.0.0:3479:3479/udp",
		"vector 127.0.0.1:24224:24224/tcp",
		"victoria-logs 127.0.0.1:9428:9428/tcp",
	]);
	for (const [name, prefix] of [
		["speech-extractor", "EXTRACTOR"],
		["speech-recognizer", "RECOGNIZER"],
		["text-processor", "PROCESSOR"],
		["voice-synthesizer", "SYNTHESIZER"],
		["japanese-analyzer", "ANALYZER"],
	]) {
		assert.equal(
			full[name].environment[`SINCRO_${prefix}_PUBLIC_BIND_HOST`],
			name,
		);
	}
	assert.equal(full["japanese-analyzer"].environment.SINCRO_ANALYZER_MODE, "mecari");
	assert.equal(
		full["japanese-analyzer"].environment.SINCRO_ANALYZER_MECARI_WORKER,
		"/opt/sincromisor/mecari/mecari_worker",
	);
	assert.equal(
		full["japanese-analyzer"].environment.SINCRO_ANALYZER_MECARI_MODEL,
		"/opt/sincromisor/mecari/mecari_prons_pitch.bin",
	);
	assert.equal(
		full["voice-synthesizer"].environment.SINCRO_SYNTHESIZER_QUERY_SOURCE,
		"japanese_analyzer",
	);
	assert(full["consul-agent"].command.includes("-advertise="));
	assert.equal(full["consul-agent"].environment.SINCRO_LOG_HOST, "local");
	assert(
		full["sincro-frontend"].volumes.some(
			(v) => v.target === "/opt/sincromisor/custom-characters" && v.read_only,
		),
	);
	assert(
		full["sincro-rtc"].volumes.some(
			(v) => v.target === "/opt/sincromisor/custom-characters" && v.read_only,
		),
	);
	assert(full["sincro-rtc"].command.includes("--custom-characters-dir"));
});

test("分散fullはRTC・下流API・ログとConsulのホスト間通信を管理IPへ追加する", () => {
	const full = config("full", ["distributed"]);
	const expected = ports(config("full"));
	for (const [name, port] of [
		["sincro-rtc", 8001],
		["speech-extractor", 8002],
		["speech-recognizer", 8003],
		["text-processor", 8004],
		["voice-synthesizer", 8005],
		["japanese-analyzer", 8008],
		["sincro-consul-server", 8300],
		["victoria-logs", 9428],
		["sincro-s3", 8333],
	])
		expected.push(`${name} ${managementHost}:${port}:${port}/tcp`);
	for (const [name, port] of [
		["sincro-consul-server", 8301],
		["consul-agent", 8311],
	]) {
		for (const protocol of ["tcp", "udp"])
			expected.push(`${name} ${managementHost}:${port}:${port}/${protocol}`);
	}
	assert.deepEqual(ports(full), expected.sort());
});

test("管理用ポートをループバックに限定し、分散rtcにはログ収集側を同梱する", () => {
	const rtc = config("rtc", ["distributed", "management"]);
	assert.deepEqual(Object.keys(rtc).sort(), [
		"consul-agent",
		"consul-logging-registrar",
		"log-observer",
		"log-router",
		"sincro-rtc",
		"vector",
	]);
	assert.equal(
		rtc["sincro-rtc"].depends_on["consul-agent"].condition,
		"service_healthy",
	);
	assert.deepEqual(
		ports(rtc),
		[
			`consul-agent ${managementHost}:8311:8311/tcp`,
			`consul-agent ${managementHost}:8311:8311/udp`,
			"sincro-rtc 127.0.0.1:3479:3479/udp",
			"sincro-rtc 127.0.0.1:8001:8001/tcp",
			`sincro-rtc ${managementHost}:8001:8001/tcp`,
			"vector 127.0.0.1:24224:24224/tcp",
		].sort(),
	);
	assert.deepEqual(ports(config("full", ["management"])), [
		"sincro-consul-server 127.0.0.1:8500:8500/tcp",
		"sincro-frontend 127.0.0.1:8086:80/tcp",
		"sincro-rtc 127.0.0.1:3479:3479/udp",
		"sincro-rtc 127.0.0.1:8001:8001/tcp",
		"vector 127.0.0.1:24224:24224/tcp",
		"victoria-logs 127.0.0.1:9428:9428/tcp",
	]);
});

test("start-agent.shはホスト識別子を検証し、ノード名とDNS再帰解決を付与する", () => {
	const dir = mkdtempSync(join(tmpdir(), "consul-agent-start-test-"));
	try {
		const fakeEntry = join(dir, "fake-entrypoint.sh");
		writeFileSync(
			fakeEntry,
			'#!/bin/sh\nfor arg in "$@"; do printf "%s\\n" "$arg"; done\n',
			"utf8",
		);
		chmodSync(fakeEntry, 0o755);
		const scriptPath = join(dir, "start-agent.sh");
		const script = readFileSync("Docker/consul/start-agent.sh", "utf8").replace(
			"/usr/local/bin/docker-entrypoint.sh",
			`"${fakeEntry}"`,
		);
		writeFileSync(scriptPath, script, "utf8");

		const ok = spawnSync("sh", [scriptPath, "-serf-lan-port=8311"], {
			encoding: "utf8",
			env: { PATH: process.env.PATH, SINCRO_LOG_HOST: "rtc-node01" },
		});
		assert.equal(ok.status, 0, ok.stderr);
		assert.deepEqual(ok.stdout.trim().split("\n"), [
			"agent",
			"-serf-lan-port=8311",
			"-node=agent-rtc-node01",
			"-recursor=127.0.0.11",
		]);

		for (const invalid of ["", "bad host", "host;rm", "host/1"]) {
			const ng = spawnSync("sh", [scriptPath, "-serf-lan-port=8311"], {
				encoding: "utf8",
				env: { PATH: process.env.PATH, SINCRO_LOG_HOST: invalid },
			});
			assert.notEqual(ng.status, 0, `expected failure for ${invalid}`);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("translateとanalyzer単独プロファイルにもログ収集を同梱する", () => {
	for (const profile of ["translate", "analyzer"]) {
		const services = config(profile);
		for (const name of [
			"vector",
			"log-observer",
			"log-router",
			"consul-logging-registrar",
		]) {
			assert.ok(services[name], `${profile}: ${name}`);
		}
	}
});

test("bandogにチャットバックエンドの設定を渡す", () => {
	assert.equal(
		config("full").bandog.environment.SINCRO_CHAT_BACKEND,
		"specialist",
	);
	assert.equal(
		config("backend", [], { SINCRO_CHAT_BACKEND: "worker" }).bandog.environment
			.SINCRO_CHAT_BACKEND,
		"worker",
	);
});
