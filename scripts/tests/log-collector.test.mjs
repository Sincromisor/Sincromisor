/** テスト用ログだけのComposeで、journal・ソケット非依存のFluentd収集・転送・復旧を確認する。 */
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

const allocateLoopbackPort = () =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close((err) => (err ? reject(err) : resolve(port)));
		});
	});

test("収集対象の分離、本文解析、Consul経由の送信と障害復旧", {
	timeout: 600000,
}, async () => {
	const project = `collector-test-${process.pid}`;
	const collectorPort = await allocateLoopbackPort();
	const dir = mkdtempSync(join(tmpdir(), "collector-test-"));
	const file = join(dir, "compose.json");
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
				timeout: 120000,
				env: {
					...process.env,
					SINCRO_ENV_DIR: "examples/env",
					SINCRO_LOG_COLLECTOR_PORT: String(collectorPort),
				},
			},
		),
	);
	for (const [name, service] of Object.entries(cfg.services)) {
		if (name === "vector") {
			assert.equal(service.logging.driver, "local");
		} else {
			assert.equal(service.logging.driver, "fluentd");
			assert.equal(
				service.logging.options["fluentd-address"],
				`127.0.0.1:${collectorPort}`,
			);
			assert.equal(service.logging.options["fluentd-async"], "true");
			assert.equal(service.logging.options["fluentd-buffer-limit"], "4096");
			assert.equal(service.logging.options["fluentd-request-ack"], "true");
			assert.equal(service.logging.options.mode, "non-blocking");
		}
		for (const volume of service.volumes ?? []) {
			const source = String(volume.source ?? "");
			assert.ok(!source.includes("docker.sock"), "Dockerソケットを共有しない");
			assert.ok(!source.includes("journal"), "ホストjournalを共有しない");
		}
	}
	assert.deepEqual(
		cfg.services.vector.ports.map((p) => `${p.host_ip}:${p.published}:${p.target}`),
		[`127.0.0.1:${collectorPort}:24224`],
	);
	const names = [
		"victoria-logs",
		"consul-logs-registrar",
		"sincro-consul-server",
		"consul-agent",
		"vector",
		"log-observer",
		"log-router",
		"consul-logging-registrar",
	];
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
		networks: {
			"sincromisor-net": { ipam: { config: [{ subnet: "172.30.248.0/24" }] } },
		},
	};
	for (const [name, service] of Object.entries(services)) {
		delete service.profiles;
		if (name !== "vector") delete service.ports;
		delete service.build;
		service.pull_policy = "never";
		for (const volume of service.volumes ?? [])
			if (volume.type === "volume") isolated.volumes[volume.source] = {};
	}
	services["victoria-logs"].networks = {
		"sincromisor-net": { ipv4_address: "172.30.248.10" },
	};
	const fluentLogging = services["log-router"].logging;
	services.fixture = {
		image: "busybox:latest",
		pull_policy: "never",
		command: ["sh", "-c", 'echo "受信先起動前の非同期ログ"; sleep 600'],
		networks: ["sincromisor-net"],
		logging: fluentLogging,
	};
	services.initializer = {
		image: "busybox:latest",
		pull_policy: "never",
		network_mode: "none",
		restart: "no",
		command: ["echo", "短時間初期化コンテナ"],
		logging: fluentLogging,
	};
	services["init-before-vector"] = {
		image: "busybox:latest",
		pull_policy: "never",
		network_mode: "none",
		restart: "no",
		command: ["echo", "受信先停止中の初期化ログ"],
		logging: fluentLogging,
	};
	const save = () => writeFileSync(file, JSON.stringify(isolated));
	const compose = (...args) =>
		docker("compose", "-p", project, "-f", file, ...args);
	const agent = (...args) =>
		compose("exec", "-T", "consul-agent", ...args);
	const http = (url) => agent("wget", "-T", "5", "-qO-", url);
	const api = (path) => JSON.parse(http(`http://127.0.0.1:8500/v1/${path}`));
	const wait = async (predicate) => {
		for (let n = 0; n < 100; n++) {
			try {
				if (predicate()) return;
			} catch {
				/* Consul再同期とVectorの再試行を待つ。 */
			}
			await setTimeout(1000);
		}
		assert.fail("収集または復旧が時間切れ");
	};
	const query = (q) => {
		const output = agent(
			"wget",
			"-T",
			"5",
			"-qO-",
			`--post-data=query=${encodeURIComponent(q)}`,
			"http://victoria-logs:9428/select/logsql/query",
		);
		return output ? output.split("\n").map(JSON.parse) : [];
	};
	const rows = () => query("host:local service:fixture");
	const emit = (value) =>
		compose(
			"exec",
			"-T",
			"fixture",
			"sh",
			"-c",
			'printf "%s\\n" "$1" > /proc/1/fd/1',
			"sh",
			value,
		);
	save();
	try {
		// 1. 受信先（Vector）停止中でも通常サービス・初期化コンテナが起動し、ローカル原本が残る。
		compose("up", "-d", "fixture", "init-before-vector");
		await wait(() =>
			compose("logs", "--no-log-prefix", "init-before-vector").includes(
				"受信先停止中の初期化ログ",
			),
		);
		// 2. ログ基盤を起動し、受信先起動前に通常サービスが出したバッファ済みログの回収を確認する。
		compose("up", "-d", ...names);
		await wait(
			() => api("health/service/SincroLogs?passing=true").length === 1,
		);
		await wait(
			() => api("health/service/SincroLogCollector?passing=true").length === 1,
		);
		await wait(
			() => api("health/service/SincroLogObserver?passing=true").length === 1,
		);
		await wait(
			() => api("health/service/SincroLogRouter?passing=true").length === 1,
		);
		await wait(() =>
			rows().some((r) => r._msg === "受信先起動前の非同期ログ"),
		);
		// 3. Vector稼働中の短命初期化コンテナ（network_mode: none）とVector自身のログを確認する。
		compose("up", "-d", "initializer");
		await wait(() =>
			query("service:initializer").some((r) => r._msg === "短時間初期化コンテナ"),
		);
		await wait(() =>
			query("service:vector event:vector_runtime").some((r) =>
				/^[0-9a-f]{64}$/.test(String(r.container_id ?? "")),
			),
		);
		emit(
			JSON.stringify({
				message: "日本語のテスト用ログ",
				level: "INFO",
				event: "fixture",
				host: "forged",
				service: "forged",
				session_id: "fixture-session",
			}),
		);
		emit("解析できないテスト用ログ");
		emit('time=2026-09-22T00:00:00Z level=ERROR msg="構造付きテキスト"');
		emit("Traceback (テスト用例外):\n  テスト用スタック\nRuntimeError: テスト用失敗");
		await wait(() => rows().some((r) => r._msg === "日本語のテスト用ログ"));
		const row = rows().find((r) => r._msg === "日本語のテスト用ログ");
		assert.equal(row.host, "local");
		assert.equal(row.service, "fixture");
		assert.equal(row.project, project);
		assert.equal(row.level, "info");
		assert.equal(row.session_id, "fixture-session");
		assert.ok(row.observed_at);
		assert.ok(row.container_id);
		await wait(() => rows().some((r) => r._msg === "解析できないテスト用ログ"));
		await wait(() => rows().some((r) => r._msg.includes("テスト用失敗")));
		// 4. 未登録とConsul停止は中央のIPを直接渡さず、Caddyの失敗と再送で確認する。
		const routerPost = () =>
			compose(
				"exec",
				"-T",
				"log-router",
				"wget",
				"-T",
				"3",
				"-S",
				"-O",
				"/dev/null",
				"--post-data=",
				"http://127.0.0.1:8080/insert/jsonline",
			);
		const unavailable = () => {
			try {
				routerPost();
				return false;
			} catch (error) {
				return /HTTP\/1\.1 50[0234]/.test(String(error.stderr));
			}
		};
		assert.throws(
			() => http("http://log-router:8080/select/logsql/query"),
			/404/,
		);
		compose("stop", "consul-logs-registrar");
		compose(
			"exec",
			"-T",
			"consul-agent",
			"consul",
			"services",
			"deregister",
			"-id=SincroLogs_local",
		);
		await wait(unavailable);
		emit("未登録中の保持");
		compose("start", "consul-logs-registrar");
		await wait(() => rows().some((r) => r._msg === "未登録中の保持"));
		compose("stop", "consul-agent");
		await wait(unavailable);
		emit("Consul停止中の保持");
		compose("start", "consul-agent");
		await wait(() => rows().some((r) => r._msg === "Consul停止中の保持"));
		// 5. 対象外プロジェクトのコンテナが同じFluent受信口へ送っても中央へ混入しない。
		docker(
			"run",
			"--rm",
			"--pull=never",
			"--label",
			"com.docker.compose.project=other-fixture",
			"--label",
			"com.docker.compose.service=fixture",
			"--log-driver",
			"fluentd",
			"--log-opt",
			`fluentd-address=127.0.0.1:${collectorPort}`,
			"--log-opt",
			"fluentd-async=true",
			"--log-opt",
			"labels=com.docker.compose.project,com.docker.compose.service",
			"busybox:latest",
			"echo",
			"対象外プロジェクト",
		);
		emit("対象分離の確認");
		await wait(() => rows().some((r) => r._msg === "対象分離の確認"));
		assert.ok(!rows().some((r) => r._msg === "対象外プロジェクト"));
		// 6. 中央停止・IP変更でもディスクバッファが保持し、再送される。
		compose("stop", "victoria-logs");
		emit("中央停止中の保持");
		await wait(() => {
			const lines = http("http://vector:9598/metrics").split("\n");
			const total = (name) =>
				Number(
					lines
						.find(
							(line) =>
								line.startsWith(`vector_buffer_${name}_events_total{`) &&
								line.includes('component_id="central"'),
						)
						?.match(/} ([0-9.]+)/)?.[1] ?? 0,
				);
			return total("received") > total("sent");
		});
		assert.equal(http("http://log-router:8080/health"), "");
		assert.throws(
			() => http("http://log-router:8080/insert/jsonline"),
			/50[0234]/,
		);
		services["victoria-logs"].networks["sincromisor-net"].ipv4_address =
			"172.30.248.11";
		save();
		compose("up", "-d", "--no-deps", "--force-recreate", "victoria-logs");
		await wait(() => rows().some((r) => r._msg === "中央停止中の保持"));
		// 7. Vector停止・旧journal-gap.json残存ボリュームからの再開で、自動復旧と再配送を確認する。
		const beforeRecreate = JSON.parse(
			compose(
				"exec",
				"-T",
				"vector",
				"cat",
				"/var/lib/vector/collector-health.json",
			),
		);
		// 旧方式の欠落マーカーが既存vector-dataボリュームへ残っている状態を再現する。
		compose(
			"exec",
			"-T",
			"vector",
			"sh",
			"-c",
			`printf '{"event":"logging_loss_unknown","reason":"journal_cursor_missing","from":"2026-09-22T00:00:00Z","to":"2026-09-22T01:00:00Z","loss_count":null}\\n' > /var/lib/vector/journal-gap.json`,
		);
		compose("stop", "vector");
		emit("収集停止中のバッファ保持");
		assert.match(
			compose("logs", "--no-log-prefix", "fixture"),
			/収集停止中のバッファ保持/,
		);
		await wait(() =>
			api("health/checks/SincroLogCollector").some(
				(check) => check.Status === "critical",
			),
		);
		await wait(() =>
			api("health/checks/SincroLogObserver").some(
				(check) => check.Status === "critical",
			),
		);
		compose("up", "-d", "--no-deps", "--force-recreate", "vector");
		const afterRecreate = JSON.parse(
			compose(
				"exec",
				"-T",
				"vector",
				"cat",
				"/var/lib/vector/collector-health.json",
			),
		);
		assert.notEqual(afterRecreate.start_id, beforeRecreate.start_id);
		assert.equal(afterRecreate.healthy, false);
		await wait(
			() => api("health/service/SincroLogCollector?passing=true").length === 1,
		);
		await wait(
			() => api("health/service/SincroLogObserver?passing=true").length === 1,
		);
		// 旧欠落マーカーは削除せずに自動復旧し、停止中にバッファされたログと障害記録が届く。
		compose("exec", "-T", "vector", "test", "-f", "/var/lib/vector/journal-gap.json");
		await wait(() => rows().some((r) => r._msg === "収集停止中のバッファ保持"));
		await wait(() =>
			query("service:log-observer event:logging_loss_unknown").some(
				(r) => r.reason === "collector_unavailable",
			),
		);
		await wait(() =>
			query("service:log-observer event:logging_recovery").some(
				(r) => r.reason === "collector_restarted",
			),
		);
		compose("up", "-d", "--force-recreate", "fixture");
		emit("再作成後のログ");
		await wait(() => rows().some((r) => r._msg === "再作成後のログ"));
	} catch (error) {
		console.error(
			compose(
				"logs",
				"--tail",
				"35",
				"vector",
				"log-observer",
				"log-router",
				"consul-agent",
			),
		);
		throw error;
	} finally {
		compose("down", "-v");
		rmSync(dir, { recursive: true, force: true });
	}
});

test(
	"死活確認ログのディスクバッファ保持と再起動後の再送",
	{
		skip: !(process.env.VECTOR_BIN && process.env.VICTORIA_LOGS_BIN),
	},
	async () => {
		const { checkProbeReplay } = await import("./log-probe-replay.mjs");
		await checkProbeReplay(
			process.env.VECTOR_BIN,
			process.env.VICTORIA_LOGS_BIN,
		);
	},
);
