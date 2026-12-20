/** 実際のfluent入力・ディスクバッファ・中央sinkで、死活確認ログの保持と再起動後の再送を検査する。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function waitFor(check) {
	for (let i = 0; i < 200; i++) {
		if (await check()) return;
		await delay(100);
	}
	assert.fail("配送または復旧の確認が時間切れ");
}

async function freePort() {
	const server = createTcpServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address();
	await new Promise((resolve) => server.close(resolve));
	return port;
}

/** テスト用の Fluent Forward メッセージ [tag, epochSec, record] を MessagePack へ最小符号化する。 */
function encodeMsgpack(value) {
	if (typeof value === "string") {
		const buf = Buffer.from(value, "utf8");
		if (buf.length < 32) return Buffer.concat([Buffer.from([0xa0 | buf.length]), buf]);
		if (buf.length < 256) return Buffer.concat([Buffer.from([0xd9, buf.length]), buf]);
		const head = Buffer.alloc(3);
		head[0] = 0xda;
		head.writeUInt16BE(buf.length, 1);
		return Buffer.concat([head, buf]);
	}
	if (typeof value === "number") {
		const head = Buffer.alloc(5);
		head[0] = 0xce;
		head.writeUInt32BE(Math.floor(value), 1);
		return head;
	}
	if (Array.isArray(value)) {
		assert.ok(value.length < 16);
		return Buffer.concat([Buffer.from([0x90 | value.length]), ...value.map(encodeMsgpack)]);
	}
	const entries = Object.entries(value);
	assert.ok(entries.length < 16);
	return Buffer.concat([
		Buffer.from([0x80 | entries.length]),
		...entries.flatMap(([k, v]) => [encodeMsgpack(k), encodeMsgpack(v)]),
	]);
}

async function sendFluent(port, record) {
	const payload = encodeMsgpack(["fixture", Math.floor(Date.now() / 1000), record]);
	const socket = createConnection({ host: "127.0.0.1", port });
	await once(socket, "connect");
	socket.end(payload);
	await once(socket, "close");
}

export async function checkProbeReplay(vector, victoria) {
	const dir = mkdtempSync(join(tmpdir(), "probe-replay-"));
	const processes = new Set();
	const run = (bin, args) => {
		const child = spawn(bin, args, {
			env: {
				...process.env,
				VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION: "true",
				SINCRO_LOG_HOST: "fixture",
				SINCRO_LOG_PROJECT: "fixture",
			},
			stdio: ["ignore", "ignore", "pipe"],
		});
		child.stderr.on("data", (chunk) => {
			if (process.env.PROBE_TEST_DEBUG) process.stderr.write(chunk);
		});
		processes.add(child);
		child.once("exit", () => processes.delete(child));
		return child;
	};
	const centralPort = await freePort();
	const fluentPort = await freePort();
	const central = `http://127.0.0.1:${centralPort}`;
	let accept = true;
	let pending = 0;
	const router = createServer(async (req, res) => {
		if (!accept) {
			pending++;
			req.resume();
			res.writeHead(503).end();
			return;
		}
		try {
			const r = await fetch(central + req.url, {
				method: "POST",
				headers: {
					"Content-Encoding": "gzip",
					"Content-Type": "application/stream+json",
				},
				body: req,
				duplex: "half",
			});
			res.writeHead(r.status).end();
		} catch {
			res.writeHead(503).end();
		}
	});
	router.listen(0, "127.0.0.1");
	await once(router, "listening");
	try {
		run(victoria, [
			`-httpListenAddr=127.0.0.1:${centralPort}`,
			`-storageDataPath=${join(dir, "central")}`,
		]);
		await waitFor(() =>
			fetch(`${central}/health`).then(
				(r) => r.ok,
				() => false,
			),
		);
		const config = readFileSync("configs/vector.toml", "utf8")
			.replace('"/var/lib/vector"', JSON.stringify(dir))
			.replace('"0.0.0.0:24224"', JSON.stringify(`127.0.0.1:${fluentPort}`))
			.replaceAll("log-router:8080", `127.0.0.1:${router.address().port}`)
			.replaceAll("0.0.0.0:8686", "127.0.0.1:0")
			.replaceAll("0.0.0.0:9598", "127.0.0.1:0")
			.replaceAll("= 300000", "= 4000");
		const path = join(dir, "vector.toml");
		writeFileSync(path, config);
		const start = () => run(vector, ["--config", path]);
		const waitListening = () =>
			waitFor(
				() =>
					new Promise((resolve) => {
						const s = createConnection({ host: "127.0.0.1", port: fluentPort });
						s.once("connect", () => {
							s.end();
							resolve(true);
						});
						s.once("error", () => resolve(false));
					}),
			);
		let worker = start();
		await waitListening();
		const emit = (status, uri = "/api/v1/Frontend/statuses") =>
			sendFluent(fluentPort, {
				"com.docker.compose.project": "fixture",
				"com.docker.compose.service": "sincro-frontend",
				container_id: "frontend",
				source: "stdout",
				log: JSON.stringify({
					status,
					request: {
						method: "GET",
						uri,
						headers: { Authorization: "fixture-secret" },
					},
				}),
			});
		const rows = async () => {
			const response = await fetch(
				`${central}/select/logsql/query?query=${encodeURIComponent('service:="sincro-frontend"')}`,
			);
			return (await response.text())
				.trim()
				.split("\n")
				.filter(Boolean)
				.map(JSON.parse);
		};
		await emit(200);
		await waitFor(async () =>
			(await rows()).some((r) => r.outcome === "unknown"),
		);
		// 中央停止中に要約と異常・通常ログをディスクバッファへ永続化し、Vector再起動後に再送する。
		accept = false;
		await emit(200);
		await emit(200);
		await emit(503);
		await emit(200);
		await emit(500, "/api/normal");
		await waitFor(() => pending > 0);
		worker.kill("SIGTERM");
		await once(worker, "exit");
		accept = true;
		worker = start();
		await waitListening();
		await waitFor(async () => {
			const logs = await rows();
			return (
				logs.some((r) => r.outcome === "failure" && r.http_status === "503") &&
				logs.some((r) => r.outcome === "recovered") &&
				logs.some((r) => r.outcome === "summary" && r.success_count === "2") &&
				logs.some((r) => r.status === "500")
			);
		});
		assert.ok(!JSON.stringify(await rows()).includes("fixture-secret"));
	} finally {
		for (const child of [...processes]) {
			const exited = once(child, "exit");
			child.kill("SIGKILL");
			await exited;
		}
		await new Promise((resolve) => router.close(resolve));
		rmSync(dir, { recursive: true, force: true });
	}
}
