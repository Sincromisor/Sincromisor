/** 採用版VictoriaLogsで過去・未来の日付を持つテスト用ログを隔離復元する。 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const image =
	process.env.SINCRO_LOG_RESTORE_TEST_IMAGE ??
	"ghcr.io/sincromisor/victoria-logs:v1.53.0";

// 古いバックアップと、現在の既定を超える未来日付を同じtarで再現する。
const makeFixture = String.raw`
/victoria-logs-prod -storageDataPath=/data -httpListenAddr=127.0.0.1:9428 \
    -retentionPeriod=40d -futureRetention=40d >/dev/null 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || :; wait "$server" || :' EXIT
url=http://127.0.0.1:9428
until /busybox wget -q -Y off -T 1 -O /dev/null "$url/health" 2>/dev/null; do
    kill -0 "$server"
    /busybox sleep 1
done
now=$(/busybox date -u +%s)
for offset in -30 10; do
    stamp=$(/busybox date -u -d "@$((now + offset * 86400))" +%Y-%m-%dT%H:%M:%SZ)
    row=$(printf '{"timestamp":"%s","message":"テスト用ログ"}' "$stamp")
    printf '%s\n' "$row" >/tmp/log.jsonl
    /busybox wget -q -Y off -T 5 -O /dev/null --header 'Content-Type: application/stream+json' \
        --post-file /tmp/log.jsonl "$url/insert/jsonline?_time_field=timestamp&_msg_field=message"
done
kill "$server"
wait "$server"
trap - EXIT
/busybox tar -C /data -cf - .
`;

test("隔離復元は期限外の日付も検索でき、壊れたtarを拒否する", () => {
	const directory = mkdtempSync(join(tmpdir(), "sincro-log-restore-"));
	try {
		const archive = join(directory, "logs.tar");
		const fixture = execFileSync("docker", [
			"run",
			"--rm",
			"--init",
			"--network",
			"none",
			"--log-driver",
			"none",
			"--pull",
			"never",
			"--entrypoint",
			"/busybox",
			"--",
			image,
			"sh",
			"-eu",
			"-c",
			makeFixture,
		]);
		writeFileSync(archive, fixture, { mode: 0o600 });
		const args = ["scripts/logging/restore-check.sh", archive, image];
		const result = execFileSync("sh", args, { encoding: "utf8" });
		assert.deepEqual(JSON.parse(result), { rows: "2" });
		assert.deepEqual(readFileSync(archive), fixture);

		writeFileSync(archive, "invalid tar");
		const failure = spawnSync("sh", args, { encoding: "utf8" });
		assert.equal(failure.status, 1, failure.stderr);
		assert.equal(failure.stdout, "");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
