/** 分割した環境設定ファイル群の重複排除、コメントアウト既定値、優先順位、分散配置読込みを検査する。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const SPLIT_FILES = [
	"chat.env",
	"speech.env",
	"auth-logging.env",
	"secrets.env",
	"distributed.env",
	"advanced.env",
];

const cleanEnv = Object.fromEntries(
	Object.entries(process.env).filter(
		([key]) => !/^(COMPOSE_|SINCRO_)/.test(key),
	),
);

/** 指定した環境ファイルと env ディレクトリから Compose の解決結果を取得する。 */
function resolveCompose(envFile, envDir, overlays = [], extraEnv = {}) {
	return JSON.parse(
		execFileSync(
			"docker",
			[
				"compose",
				"--env-file",
				envFile,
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
					...cleanEnv,
					SINCRO_ENV_DIR: envDir,
					...extraEnv,
				},
			},
		),
	);
}

test("テンプレート群は1変数1ファイルで重複がなく、既定値項目がコメントアウトされている", () => {
	const seen = new Map();
	for (const rel of [
		"examples/compose.env",
		...SPLIT_FILES.map((name) => `examples/env/${name}`),
	]) {
		const lines = readFileSync(rel, "utf8").split(/\r?\n/);
		for (const raw of lines) {
			const trimmed = raw.trim();
			const match = trimmed.match(/^(?:#\s*)?((?:COMPOSE|SINCRO)_[A-Z0-9_]+)=/);
			if (!match) continue;
			const key = match[1];
			// COMPOSE_FILE の選択肢例は同一ファイル内で複数行コメント記載を許容する。
			if (seen.has(key)) {
				assert.equal(
					seen.get(key),
					rel,
					`${key} が複数ファイルに重複定義されています: ${seen.get(key)} / ${rel}`,
				);
			} else {
				seen.set(key, rel);
			}
			// examples/env/*.env は全項目コメントアウト既定値（sshd_config 方式）とする。
			if (rel.startsWith("examples/env/")) {
				assert.ok(
					trimmed.startsWith("#"),
					`${rel} の ${key} はコメントアウト既定値で記載してください`,
				);
			}
		}
	}
	assert.ok(
		seen.size >= 90,
		`テンプレート項目数が想定より少ない: ${seen.size}`,
	);
});

test("分割された env/*.env の値が各サービスと distributed.yml へ正しく反映される", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "sincro-env-split-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const envDir = join(dir, "env");
	cpSync("examples/env", envDir, { recursive: true });
	const rootEnv = join(dir, "root.env");
	writeFileSync(
		rootEnv,
		"COMPOSE_PROFILES=full,chat,translate\nCOMPOSE_FILE=compose.yml:compose/distributed.yml\n",
		"utf8",
	);
	writeFileSync(
		join(envDir, "chat.env"),
		"SINCRO_CHAT_BACKEND=family\nSINCRO_SYNTHESIZER_VOICEVOX_DEFAULT_STYLE_ID=3\n",
		"utf8",
	);
	writeFileSync(
		join(envDir, "speech.env"),
		"SINCRO_RECOGNIZER_PRECISION=int8\nSINCRO_TRANSLATOR_QUANTIZATION=thinker-int4\n",
		"utf8",
	);
	writeFileSync(
		join(envDir, "auth-logging.env"),
		"SINCRO_AUTH_MODE=passkey\nSINCRO_LOG_RETENTION=14d\n",
		"utf8",
	);
	writeFileSync(
		join(envDir, "secrets.env"),
		"SINCRO_AGENT_ADMIN_TOKEN=shared-test-token-value-1234567890\nSINCRO_S3_ACCESS_KEY=shareduser\n",
		"utf8",
	);
	writeFileSync(
		join(envDir, "distributed.env"),
		[
			"SINCRO_CONSUL_PUBLISH_HOST=192.0.2.55",
			"SINCRO_CONSUL_ADVERTISE_ADDR=192.0.2.55",
			"SINCRO_LOG_HOST=gpu01",
			"SINCRO_EXTRACTOR_PUBLIC_BIND_HOST=192.0.2.55",
		].join("\n") + "\n",
		"utf8",
	);
	writeFileSync(
		join(envDir, "advanced.env"),
		"SINCRO_LLAMA_CTX_SIZE=8192\nSINCRO_REGISTRY_NAME=127.0.0.1:5000\nSINCRO_EXTRACTOR_VAD_START_THRESHOLD=0.7\nSINCRO_EXTRACTOR_VAD_MIN_SPEECH_MS=160\n",
		"utf8",
	);

	// シェル環境変数へ SINCRO_CONSUL_PUBLISH_HOST を渡さず env/distributed.env のみで展開できることを確認。
	const cfg = resolveCompose(rootEnv, envDir, ["distributed"]);
	const s = cfg.services;

	assert.equal(s["text-processor"].environment.SINCRO_CHAT_BACKEND, "family");
	assert.equal(
		s["voice-synthesizer"].environment
			.SINCRO_SYNTHESIZER_VOICEVOX_DEFAULT_STYLE_ID,
		"3",
	);
	assert.equal(
		s["speech-recognizer"].environment.SINCRO_RECOGNIZER_PRECISION,
		"int8",
	);
	assert.equal(
		s["speech-translator"].environment.SINCRO_TRANSLATOR_QUANTIZATION,
		"thinker-int4",
	);
	assert.equal(s["sincro-rtc"].environment.SINCRO_AUTH_MODE, "passkey");
	assert.ok(s["victoria-logs"].command.includes("-retentionPeriod=14d"));
	assert.equal(
		s["agent-server"].environment.SINCRO_AGENT_ADMIN_TOKEN,
		"shared-test-token-value-1234567890",
	);
	assert.equal(
		s["sincro-rtc"].environment.SINCRO_AGENT_ADMIN_TOKEN,
		"shared-test-token-value-1234567890",
	);
	assert.equal(
		s["speech-recognizer"].environment.SINCRO_S3_ACCESS_KEY,
		"shareduser",
	);
	assert.equal(
		s["speech-extractor"].environment.SINCRO_EXTRACTOR_PUBLIC_BIND_HOST,
		"192.0.2.55",
	);
	assert.equal(
		s["speech-extractor"].environment.SINCRO_EXTRACTOR_VAD_START_THRESHOLD,
		"0.7",
	);
	assert.equal(
		s["speech-extractor"].environment.SINCRO_EXTRACTOR_VAD_MIN_SPEECH_MS,
		"160",
	);
	assert.equal(s["consul-agent"].environment.SINCRO_LOG_HOST, "gpu01");
	assert.equal(
		s["consul-logs-registrar"].environment.SINCRO_LOG_PUBLIC_HOST,
		"192.0.2.55",
	);
	assert.ok(
		s["sincro-rtc"].ports.some(
			(p) => p.host_ip === "192.0.2.55" && String(p.published) === "8001",
		),
	);
	assert.equal(
		s["llama-server"].command[
			s["llama-server"].command.indexOf("--ctx-size") + 1
		],
		"8192",
	);
	assert.equal(s["sincro-rtc"].image, "127.0.0.1:5000/sincro-rtc:latest");
});

test("ルート .env の指定は env/*.env より優先され既存 .env からの段階移行を壊さない", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "sincro-env-precedence-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const envDir = join(dir, "env");
	cpSync("examples/env", envDir, { recursive: true });
	writeFileSync(
		join(envDir, "chat.env"),
		"SINCRO_CHAT_BACKEND=family\n",
		"utf8",
	);
	const rootEnv = join(dir, "root.env");
	writeFileSync(
		rootEnv,
		"COMPOSE_PROFILES=full,chat\nSINCRO_CHAT_BACKEND=worker\nSINCRO_COMPOSE_NETWORK_SUBNET=172.29.0.0/16\n",
		"utf8",
	);

	const cfg = resolveCompose(rootEnv, envDir);
	assert.equal(
		cfg.services["text-processor"].environment.SINCRO_CHAT_BACKEND,
		"worker",
	);
	assert.equal(
		cfg.networks["sincromisor-net"].ipam.config[0].subnet,
		"172.29.0.0/16",
	);
});
