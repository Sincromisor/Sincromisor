/** 独立したネットワークと保存状態を持つ2収集元から、中央1台への配送を確認する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";

const docker = (...args) =>
	execFileSync("docker", args, { encoding: "utf8", timeout: 120000 }).trim();

// DockerデーモンのFluentd接続先をテストごとに分離する。
const allocateLoopbackPort = () =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close((err) => (err ? reject(err) : resolve(port)));
		});
	});

async function waitForVector(compose) {
	const id = compose("ps", "-q", "vector");
	assert.ok(id);
	for (let attempt = 0; attempt < 60; attempt++) {
		if (
			docker("inspect", "--format", "{{.State.Health.Status}}", id) ===
			"healthy"
		)
			return;
		await setTimeout(1000);
	}
	assert.fail("Vectorの受信準備が時間切れ");
}

// Composeのホスト識別とプロジェクト選別をそれぞれ展開し、状態ボリュームは共有しない。
function collector(dir, suffix, collectorPort) {
	const project = `multihost-${process.pid}-${suffix}`;
	const host = `fixture-${suffix}`;
	const cfg = JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"-p",
				project,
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
					...process.env,
					SINCRO_ENV_DIR: "examples/env",
					SINCRO_LOG_HOST: host,
					SINCRO_LOG_COLLECTOR_PORT: String(collectorPort),
				},
			},
		),
	);
	const names = [
		"sincro-consul-server",
		"consul-agent",
		"consul-logs-registrar",
		"vector",
		"log-observer",
		"log-router",
		"consul-logging-registrar",
	];
	if (suffix === "a") names.push("victoria-logs");
	const services = Object.fromEntries(
		names.map((name) => [name, cfg.services[name]]),
	);
	if (process.env.VECTOR_TEST_IMAGE)
		services.vector.image = process.env.VECTOR_TEST_IMAGE;
	if (process.env.LOG_OBSERVER_TEST_IMAGE)
		services["log-observer"].image = process.env.LOG_OBSERVER_TEST_IMAGE;
	const isolated = {
		services,
		volumes: {},
		networks: { "sincromisor-net": {} },
	};
	for (const [name, service] of Object.entries(services)) {
		delete service.profiles;
		if (name !== "vector") delete service.ports;
		delete service.build;
		service.pull_policy = "never";
		for (const volume of service.volumes ?? []) {
			assert.ok(!JSON.stringify(volume).includes("docker.sock"));
			if (name === "vector")
				assert.ok(!JSON.stringify(volume).includes("journal"));
			if (volume.type === "volume") isolated.volumes[volume.source] = {};
		}
	}
	services.fixture = {
		image: "busybox:latest",
		command: ["sh", "-c", "sleep 600"],
		networks: ["sincromisor-net"],
		logging: services["log-router"].logging,
	};
	const file = join(dir, `${suffix}.json`);
	writeFileSync(file, JSON.stringify(isolated));
	const compose = (...args) =>
		docker("compose", "-p", project, "-f", file, ...args);
	return { project, host, compose };
}

test("独立した2収集元の識別と中央保存先の共有", {
	timeout: 300000,
}, async () => {
	const [firstPort, secondPort] = await Promise.all([
		allocateLoopbackPort(),
		allocateLoopbackPort(),
	]);
	assert.notEqual(firstPort, secondPort);
	const dir = mkdtempSync(join(tmpdir(), "multihost-test-"));
	const first = collector(dir, "a", firstPort);
	const second = collector(dir, "b", secondPort);
	const query = () => {
		const output = first.compose(
			"exec",
			"-T",
			"consul-agent",
			"wget",
			"-T",
			"5",
			"-qO-",
			"--post-data=query=service:fixture",
			"http://victoria-logs:9428/select/logsql/query",
		);
		return output ? output.split("\n").map(JSON.parse) : [];
	};
	try {
		first.compose("up", "-d");
		second.compose("up", "-d");
		// 中央だけを両ネットワークへ接続し、収集元同士に通信やボリューム共有を作らない。
		docker(
			"network",
			"connect",
			"--alias",
			"victoria-logs",
			`${second.project}_sincromisor-net`,
			first.compose("ps", "-q", "victoria-logs"),
		);
		await Promise.all([
			waitForVector(first.compose),
			waitForVector(second.compose),
		]);
		for (const source of [first, second]) {
			source.compose(
				"exec",
				"-T",
				"fixture",
				"sh",
				"-c",
				'printf "%s\\n" "$1" > /proc/1/fd/1',
				"sh",
				`独立収集-${source.host}`,
			);
		}
		let rows = [];
		for (let n = 0; n < 120; n++) {
			try {
				rows = query();
				if (
					[first, second].every((source) =>
						rows.some((row) => row._msg === `独立収集-${source.host}`),
					)
				)
					break;
			} catch {
				/* 中央の起動とConsul登録を待つ。 */
			}
			await setTimeout(1000);
		}
		for (const source of [first, second]) {
			const matched = rows.filter(
				(row) => row._msg === `独立収集-${source.host}`,
			);
			assert.ok(matched.length > 0, `${source.host}の配送が時間切れ`);
			for (const row of matched) {
				assert.equal(row.host, source.host);
				assert.equal(row.project, source.project);
				assert.equal(row.service, "fixture");
				assert.ok(row.container_id);
			}
		}
	} catch (error) {
		// テスト用構成の診断を後始末前に保存し、収集元のログを確認する。
		for (const source of [first, second]) {
			console.error(
				source.compose(
					"logs",
					"--tail",
					"30",
					"vector",
					"log-observer",
					"log-router",
				),
			);
		}
		throw error;
	} finally {
		// 中央を先に削除し、追加接続した第2ネットワークもComposeで解放できるようにする。
		first.compose("down", "-v");
		second.compose("down", "-v");
		rmSync(dir, { recursive: true, force: true });
	}
});
