/** モックの起動処理で、失敗段階と終了コードだけが出ることを確認する。 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// 起動元の作業ディレクトリにかかわらず、このテストと同じリポジトリのスクリプトを使う。
const cwd = new URL("../../../", import.meta.url);

test("登録とS3署名確認の失敗を成功にせず秘密を出さない", () => {
	const dir = mkdtempSync(join(tmpdir(), "runtime-shell-"));
	const env = {
		...process.env,
		PATH: `${dir}:${process.env.PATH}`,
		S3_USER: "test",
		S3_ACCESS_KEY: "test",
		S3_SECRET_KEY: "private-secret-token",
		S3_BUCKETS: "test",
		S3_ACTIONS: "Read",
	};
	const command = (name, body) =>
		writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	const rows = (result) =>
		result.stdout
			.split("\n")
			.filter((line) => line.startsWith("{"))
			.map((line) => JSON.parse(line));
	try {
		command("consul", "echo private-response-token; exit 7");
		const registered = spawnSync(
			"sh",
			["-c", ". ./Docker/common/service-register.sh && register_service fake"],
			{ cwd, env, encoding: "utf8" },
		);
		assert.equal(registered.status, 7);
		assert.deepEqual(
			rows(registered).map((row) => row.outcome),
			["failed"],
		);
		assert.equal(rows(registered)[0].level, "error");
		assert(!registered.stdout.includes("private-"));
		command("weed", "cat; echo private-response-token; exit 0");
		command("curl", "exit 22");
		const bootstrap = spawnSync("sh", ["Docker/seaweedfs/s3-bootstrap.sh"], {
			cwd,
			env,
			encoding: "utf8",
		});
		assert.equal(bootstrap.status, 22);
		assert.equal(rows(bootstrap).at(-1).stage, "signature_check");
		assert.equal(rows(bootstrap).at(-1).outcome, "failed");
		assert(!bootstrap.stdout.includes("private-"));
		for (const [file, variable] of [
			["with-token.sh", "SINCRO_AGENT_ADMIN_TOKEN"],
			["with-s3-secret.sh", "SINCRO_S3_SECRET_KEY"],
		]) {
			const wrapper = spawnSync(
				"sh",
				[`Docker/service-initializer/${file}`, "sh", "-c", "exit 0"],
				{
					cwd,
					env: { ...env, [variable]: "private-secret-token" },
					encoding: "utf8",
				},
			);
			assert.equal(wrapper.status, 0);
			assert.deepEqual(rows(wrapper), [
				{ event: "service_entrypoint", stage: "exec", outcome: "ready" },
			]);
			assert(!wrapper.stdout.includes("private-"));
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("登録ループの実行回数とログの期間・復旧を別々に数える", () => {
	const result = spawnSync(
		"sh",
		[
			"-c",
			`
. Docker/common/service-register.sh
calls=0
consul() { calls=$((calls + 1)); [ "$calls" -ne 5 ] || return 7; }
date() { echo $((calls * 150)); }
for step in 1 2 3 4 5 6; do register_service fake || [ "$?" = 7 ] || exit 1; done
[ "$calls" = 6 ]`,
		],
		{ cwd, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	const rows = result.stdout.trim().split("\n").map(JSON.parse);
	assert.deepEqual(
		rows.map((row) => row.outcome),
		["success", "summary", "failed", "recovered"],
	);
	assert.deepEqual(
		[rows[1].success_count, rows[1].period_start, rows[1].period_end],
		[3, 300, 600],
	);
});

test("Redisの監視ループはIP変更時に旧IDを解除して再登録する", () => {
	const result = spawnSync(
		"sh",
		[
			"-c",
			`
. Docker/common/service-register.sh
cycle=0
kill() { [ "$cycle" -lt 3 ]; }
sleep() { [ "$1" = 30 ] && cycle=$((cycle+1)); }
hostname() { if [ "$cycle" -lt 3 ]; then echo first; else echo second; fi; }
replace_template_vars() { :; }
consul() { echo "$2" >&3; }
exec 3>&2
register_service fixture
monitor_ip_and_reregister redis 6379 fixture 1`,
		],
		{ cwd, encoding: "utf8" },
	);
	assert.equal(result.status, 0);
	assert.deepEqual(result.stderr.trim().split("\n"), [
		"register",
		"register",
		"register",
		"deregister",
		"register",
	]);
	const rows = result.stdout.trim().split("\n").map(JSON.parse);
	assert.deepEqual(
		rows.map((row) => row.stage),
		["register", "register", "address_changed", "deregister", "register"],
	);
	assert.equal(rows[1].success_count, 2);
});

test("bandogは会話の提供範囲と推論基盤に合わせて必須監視を切り替える", () => {
	const dir = mkdtempSync(join(tmpdir(), "bandog-mode-"));
	try {
		const script = readFileSync(new URL("Docker/consul/bandog.sh", cwd), "utf8")
			.replaceAll("/services.status", join(dir, "services.status"))
			.replace("sleep 10", "break");
		writeFileSync(
			join(dir, "nslookup"),
			'#!/bin/sh\ncase "$2" in AgentServer.*|LlamaServer.*) exit 1;; esac\nexit 0\n',
			{ mode: 0o755 },
		);
		for (const [backend, engine, layout, count] of [
			["specialist", "llama", "current", 2],
			["family", "llama", "cpu-all", 2],
			["family", "external", "cpu-all", 1],
			["specialist", "external", "cpu-chat", 1],
			["specialist", "external", "cpu-sincro", 0],
			["worker", "llama", "cpu-all", 0],
			["worker", "external", "cpu-all", 0],
			["unknown", "llama", "current", -1],
			["specialist", "unknown", "current", -1],
		]) {
			const result = spawnSync("sh", ["-c", script], {
				cwd,
				encoding: "utf8",
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					SINCRO_CHAT_BACKEND: backend,
					SINCRO_LLM_ENGINE: engine,
					SINCRO_RECOGNIZER_LAYOUT: layout,
					CONSUL_DNS_ADDR: "test",
				},
			});
			const status = readFileSync(join(dir, "services.status"), "utf8").trim();
			if (count < 0) {
				assert.equal(result.status, 1);
				assert.equal(status, "1");
				continue;
			}
			assert.equal(result.status, 0, result.stderr);
			assert.equal(status, String(count));
			assert.equal(
				result.stdout.includes('"target_service":"AgentServer"'),
				count > 0,
			);
			assert.equal(
				result.stdout.includes('"target_service":"LlamaServer"'),
				count === 2,
			);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Vectorのトップレベルと入れ子のマスクがAPIキー名を除去する", () => {
	const source = readFileSync(new URL("configs/vector.toml", cwd), "utf8");
	const patterns = [...source.matchAll(/!match\(key, r'\(\?i\)([^']+)'\)/g)];
	assert.equal(patterns.length, 2);
	for (const match of patterns) {
		const regex = new RegExp(match[1], "i");
		for (const secret of [
			"api_key",
			"apikey",
			"SINCRO_PROCESSOR_WORKER_API_KEY",
			"SINCRO_AGENT_LLM_API_KEY",
			"Authorization",
			"password",
		]) {
			assert(regex.test(secret), secret);
		}
		assert(!regex.test("actor_user_id"));
	}
});
