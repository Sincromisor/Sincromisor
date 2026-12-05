/** 実際のjournald入力・ディスクバッファ・中央sinkで、テスト用のjournal原本の配送確認と再読取を検査する。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail("配送または読取位置の更新が時間切れ");
}

export async function checkProbeReplay(vector, victoria) {
  const dir = mkdtempSync(join(tmpdir(), "probe-replay-"));
  const journal = join(dir, "rows");
  const checkpoint = join(dir, "host_journal", "checkpoint.txt");
  const position = () => {
    try {
      return Number(readFileSync(checkpoint, "utf8").split("\n")[0]);
    } catch {
      return 0;
    }
  };
  // モックのjournalctlだけがテスト用のjournal原本を読む。再開位置はVectorから渡された引数を使う。
  writeFileSync(journal, "");
  const reader = join(dir, "journalctl");
  writeFileSync(
    reader,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "systemd 258"; exit; fi
start=1
for arg do case "$arg" in --after-cursor=*) start=$(( \${arg#*=} + 1 ));; esac; done
exec tail --pid="$PPID" -n +"$start" -F -s 0.1 '${journal}'
`,
    { mode: 0o755 },
  );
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
  const portServer = createServer();
  portServer.listen(0, "127.0.0.1");
  await once(portServer, "listening");
  const central = "http://127.0.0.1:" + portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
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
      "-httpListenAddr=" + central.slice(7),
      "-storageDataPath=" + join(dir, "central"),
    ]);
    await waitFor(() =>
      fetch(central + "/health").then(
        (r) => r.ok,
        () => false,
      ),
    );
    const config = readFileSync("configs/vector.toml", "utf8")
      .replace('"/var/lib/vector"', JSON.stringify(dir))
      .replace(
        'type = "journald"',
        'type = "journald"\nbatch_size = 1\njournalctl_path = ' +
          JSON.stringify(reader),
      )
      .replaceAll("log-router:8080", "127.0.0.1:" + router.address().port)
      .replaceAll("0.0.0.0:8686", "127.0.0.1:0")
      .replaceAll("0.0.0.0:9598", "127.0.0.1:0")
      .replaceAll("= 300000", "= 6000");
    const path = join(dir, "vector.toml");
    writeFileSync(path, config);
    const start = () => run(vector, ["--config", path]);
    let worker = start();
    let cursor = 0;
    const emit = (status, uri = "/api/v1/Frontend/statuses") => {
      cursor++;
      appendFileSync(
        journal,
        JSON.stringify({
          __CURSOR: String(cursor),
          __REALTIME_TIMESTAMP: String(Date.now() * 1000),
          COM_DOCKER_COMPOSE_PROJECT: "fixture",
          COM_DOCKER_COMPOSE_SERVICE: "sincro-frontend",
          CONTAINER_ID_FULL: "frontend",
          MESSAGE: JSON.stringify({
            status,
            request: {
              method: "GET",
              uri,
              headers: { Authorization: "fixture-secret" },
            },
          }),
        }) + "\n",
      );
    };
    const rows = async () => {
      const response = await fetch(
        central +
          "/select/logsql/query?query=" +
          encodeURIComponent('service:="sincro-frontend"'),
      );
      return (await response.text())
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse);
    };
    emit(200);
    await waitFor(async () =>
      (await rows()).some((r) => r.outcome === "unknown"),
    );
    // 後続の成功を集約中にVectorを中断する。中央停止中は要約の確定後もcursorが進まない。
    await waitFor(() => position() === 1);
    accept = false;
    emit(200);
    emit(200);
    emit(200);
    await waitFor(() => pending > 0);
    assert.equal(position(), 1);
    accept = true;
    await waitFor(() => position() === 4);
    await waitFor(async () =>
      (await rows()).some((r) => r.success_count === "3"),
    );
    // 未確定の要約の後ろに通常ログを送り、その受理後も手前のcursorで止まることを確認する。
    emit(200);
    emit(200);
    emit(200);
    emit(500, "/api/normal");
    await waitFor(async () => (await rows()).some((r) => r.status === "500"));
    assert.equal(position(), 4);
    worker.kill("SIGKILL");
    await once(worker, "exit");
    assert.equal(position(), 4);
    emit(503);
    emit(200);
    accept = true;
    worker = start();
    await waitFor(async () => {
      const logs = await rows();
      return (
        logs.filter((r) => r.outcome === "unknown").length >= 2 &&
        logs.some((r) => r.outcome === "failure" && r.http_status === "503") &&
        logs.some((r) => r.outcome === "recovered") &&
        logs.some((r) => r.status === "500") &&
        logs.some((r) => r.outcome === "summary" && r.success_count === "2")
      );
    });
    assert.ok(!JSON.stringify(await rows()).includes("fixture-secret"));
    await waitFor(() => position() === cursor);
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
