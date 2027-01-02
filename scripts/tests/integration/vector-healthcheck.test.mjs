/** VectorのFluent受信状態と時間切れ後のプロセス回収を確認する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { parse } from "yaml";

const vector = parse(readFileSync("compose/log-collector.yml", "utf8")).services
	.vector;
// イメージの取得・ビルドはしない。配置先で既に検証した同じ配布イメージも指定できる。
const image =
	process.env.VECTOR_TEST_IMAGE ?? "ghcr.io/sincromisor/vector:0.63.0";
const run = (script) =>
	execFileSync(
		"docker",
		[
			"run",
			"--rm",
			"--pull=never",
			...(vector.init ? ["--init"] : []),
			"--network=none",
			"--read-only",
			"--tmpfs=/tmp:exec",
			"--tmpfs=/var/lib/vector",
			"--tmpfs=/run",
			"--mount",
			`type=bind,src=${resolve("Docker/logging")},dst=/checks,readonly`,
			"--mount",
			`type=bind,src=${resolve("Docker/logging/check-vector.sh")},dst=/check-vector.sh,readonly`,
			"--entrypoint=bash",
			image,
			"-euc",
			script,
		],
		{ encoding: "utf8", timeout: 45000 },
	);

test("ComposeのヘルスチェックとマウントがFluent収集に対応する", () => {
	assert.equal(vector.init, true);
	assert.equal(vector.healthcheck.timeout, "12s");
	assert.deepEqual(vector.healthcheck.test, [
		"CMD",
		"timeout",
		"--kill-after=1s",
		"10",
		"bash",
		"/check-vector.sh",
	]);
	for (const volume of vector.volumes) {
		assert.ok(!JSON.stringify(volume).includes("journal"));
		assert.ok(!JSON.stringify(volume).includes("docker.sock"));
	}
});

test("TERMと強制終了のどちらでもinitが孤児を回収する", () => {
	assert.equal(vector.init, true);
	const command = vector.healthcheck.test.slice(1);
	assert.deepEqual(command.slice(-2), ["bash", "/check-vector.sh"]);
	assert.equal(vector.healthcheck.timeout, "12s");
	// 状態更新の子プロセスを停止させ、本番と同じtimeoutで回収する。
	const output = run(`
mkdir -p /tmp/bin
export PATH=/tmp/bin:$PATH
printf '{"start_id":"invalid"}\\n' > /var/lib/vector/collector-health.json
cat > /tmp/bin/mv <<'SH'
#!/bin/bash
echo $$ > /tmp/mv.pid
if [[ "$IGNORE_TERM" == true ]]; then trap '' TERM; fi
sleep 60 &
echo $! > /tmp/sleep.pid
wait
SH
chmod +x /tmp/bin/mv
for mode in false true; do
    export IGNORE_TERM=$mode
    status=0
    { ${command.join(" ")}; } >/tmp/check.out 2>/tmp/check.err || status=$?
    if [[ "$mode" == false ]]; then test "$status" = 124; else test "$status" = 137; fi
    # initの非同期回収を待つ。プロセス不在はゾンビが残っていないことも意味する。
    for attempt in {1..50}; do
        remaining=false
        for pidfile in /tmp/mv.pid /tmp/sleep.pid; do
            if [[ -d /proc/$(cat "$pidfile") ]]; then remaining=true; fi
        done
        if [[ "$remaining" == false ]]; then break; fi
        sleep 0.1
    done
    if [[ "$remaining" != false ]]; then
        for stat in /proc/[0-9]*/stat; do
            read -r pid comm state ppid rest < "$stat" || continue
            printf 'pid=%s comm=%s state=%s ppid=%s\\n' "$pid" "$comm" "$state" "$ppid" >&2
        done
        exit 1
    fi
    for stat in /proc/[0-9]*/stat; do
        read -r pid comm state rest < "$stat" || continue
        test "$state" != Z
    done
done
echo process_checks_passed
`);
	assert.equal(output.trim(), "process_checks_passed");
});

test("journalなしで起動状態・API・Fluent受信口の変化を記録する", () => {
	const output = run(String.raw`
test -z "$(ls -A /var/log/journal 2>/dev/null || true)"
test ! -e /run/log/journal
state=/var/lib/vector/collector-health.json

# 異常な状態から開始し、起動時に正常なUUIDへ置き換わることを確認する。
printf '{"start_id":"invalid","healthy":true}\n' > "$state"
check_failure() {
    if result=$(bash /check-vector.sh); then exit 1; fi
    test "$result" = "$1"
    grep -q '"healthy":false' "$state"
    grep -q '"reason":"'"$1"'"' "$state"
    grep -Eq '"checked_at":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"' "$state"
}
check_failure state_invalid

cat > /tmp/vector.toml <<'TOML'
data_dir = "/var/lib/vector"
[api]
enabled = true
address = "127.0.0.1:8686"
[sources.metrics]
type = "internal_metrics"
[sinks.discard]
type = "blackhole"
inputs = ["metrics"]
TOML

start_vector() {
    bash /checks/start-vector.sh --config /tmp/vector.toml >/tmp/vector.out 2>&1 &
    vector_pid=$!
    for attempt in {1..100}; do
        if grep -q '"reason":"starting"' "$state"; then break; fi
        sleep 0.1
    done
    grep -Eq '^\{"start_id":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","checked_at":"","healthy":false,"reason":"starting"\}$' "$state"
    start_id=$(sed -n 's/.*"start_id":"\([^"]*\)".*/\1/p' "$state")
}
wait_for_reason() {
    for attempt in {1..100}; do
        result=$(bash /check-vector.sh) || true
        if [[ "$result" == "$1" ]]; then return; fi
        sleep 0.1
    done
    cat /tmp/vector.out >&2
    exit 1
}
stop_vector() {
    kill "$vector_pid"
    wait "$vector_pid"
}

start_vector
wait_for_reason fluent_input_unavailable
check_failure fluent_input_unavailable
grep -q '"start_id":"'"$start_id"'"' "$state"
stop_vector
check_failure vector_unavailable
grep -q '"start_id":"'"$start_id"'"' "$state"
previous_id=$start_id

# 実際のFluentソースを追加して再起動し、APIと受信口がともに正常になることを確認する。
cat >> /tmp/vector.toml <<'TOML'
[sources.fluent]
type = "fluent"
mode = "tcp"
address = "127.0.0.1:24224"
[sinks.fluent_discard]
type = "blackhole"
inputs = ["fluent"]
TOML
start_vector
test "$start_id" != "$previous_id"
wait_for_reason fluent_available
test "$(bash /check-vector.sh)" = fluent_available
grep -q '"healthy":true' "$state"
grep -q '"reason":"available"' "$state"
grep -Eq '"checked_at":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"' "$state"
grep -q '"start_id":"'"$start_id"'"' "$state"
stop_vector
check_failure vector_unavailable
echo fluent_checks_passed
`);
	assert.equal(output.trim(), "fluent_checks_passed");
});
