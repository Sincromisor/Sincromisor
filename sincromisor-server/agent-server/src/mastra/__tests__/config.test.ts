/** 未認証起動と、誤ったURL指定を設定境界で拒否する。 */
import assert from "node:assert/strict";
import test from "node:test";
import { readConfig, resolveMemoryLlmConfig } from "../config.js";

test("管理者トークンと内部LLMの設定を検証し、秘密をエラーへ含めない", () => {
	const env = {
		SINCRO_AGENT_ADMIN_TOKEN: "test-only-token-with-at-least-32-characters",
		SINCRO_AGENT_LLM_URL: "http://llama-server:8080/v1",
		SINCRO_AGENT_LLM_MODEL: "gemma-4-E2B-it",
	};
	assert.equal(readConfig(env).SINCRO_AGENT_DB_URL, "file:/data/mastra.db");
	assert.throws(() => readConfig({}), /SINCRO_AGENT_ADMIN_TOKEN/);
	assert.throws(
		() => readConfig({ ...env, SINCRO_AGENT_LLM_URL: "file:/secret" }),
		/SINCRO_AGENT_LLM_URL/,
	);
	assert.throws(
		() => readConfig({ ...env, SINCRO_AGENT_ADMIN_TOKEN: "private-short" }),
		(error: unknown) => {
			assert(error instanceof Error);
			assert(!error.message.includes("private-short"));
			return true;
		},
	);
});

test("対話ログは既定有効、厳密なtrue/falseだけを受け取る", () => {
	const env = {
		SINCRO_AGENT_ADMIN_TOKEN: "test-only-token-with-at-least-32-characters",
		SINCRO_AGENT_LLM_URL: "http://llama:8080/v1",
		SINCRO_AGENT_LLM_MODEL: "test",
	};
	assert.equal(readConfig(env).SINCRO_LOG_CONVERSATION_ENABLED, true);
	assert.equal(
		readConfig({ ...env, SINCRO_LOG_CONVERSATION_ENABLED: "false" })
			.SINCRO_LOG_CONVERSATION_ENABLED,
		false,
	);
	for (const value of ["", "TRUE", "private-input"]) {
		assert.throws(
			() => readConfig({ ...env, SINCRO_LOG_CONVERSATION_ENABLED: value }),
			(error: unknown) =>
				error instanceof Error &&
				error.message.includes("SINCRO_LOG_CONVERSATION_ENABLED") &&
				!error.message.includes("private-input"),
		);
	}
});

test("家族記憶プロンプト予算は既定512、正の整数のみを受け取る", () => {
	const env = {
		SINCRO_AGENT_ADMIN_TOKEN: "test-only-token-with-at-least-32-characters",
		SINCRO_AGENT_LLM_URL: "http://llama:8080/v1",
		SINCRO_AGENT_LLM_MODEL: "test",
	};
	assert.equal(readConfig(env).SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET, 512);
	assert.equal(
		readConfig({
			...env,
			SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET: "1024",
		}).SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET,
		1024,
	);
	for (const invalid of ["", "0", "-10", "12.5", "private-budget"]) {
		assert.throws(
			() =>
				readConfig({
					...env,
					SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET: invalid,
				}),
			(error: unknown) =>
				error instanceof Error &&
				error.message.includes("SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET") &&
				!error.message.includes("private-budget"),
		);
	}
});

test("記憶統合用LLM設定は未指定時に会話用へフォールバックし、明示指定とアイドル秒数を検証する", () => {
	const baseEnv = {
		SINCRO_AGENT_ADMIN_TOKEN: "test-only-token-with-at-least-32-characters",
		SINCRO_AGENT_LLM_URL: "http://llama-server:8080/v1",
		SINCRO_AGENT_LLM_MODEL: "gemma-4-E2B-it",
	};

	// 未指定および空文字は会話用設定へフォールバックする。
	const fallbackConfig = readConfig({
		...baseEnv,
		SINCRO_AGENT_MEMORY_LLM_URL: "",
		SINCRO_AGENT_MEMORY_LLM_MODEL: "",
		SINCRO_AGENT_MEMORY_LLM_API_KEY: "",
	});
	assert.equal(fallbackConfig.SINCRO_AGENT_MEMORY_IDLE_SECONDS, 45);
	assert.deepEqual(resolveMemoryLlmConfig(fallbackConfig), {
		url: "http://llama-server:8080/v1",
		model: "gemma-4-E2B-it",
		apiKey: undefined,
		usesConversationLlm: true,
	});

	// 同一接続先（/v1 省略）でも会話用共用として判定する。
	const sameEndpointConfig = readConfig({
		...baseEnv,
		SINCRO_AGENT_MEMORY_LLM_URL: "http://llama-server:8080",
	});
	assert.equal(
		resolveMemoryLlmConfig(sameEndpointConfig).usesConversationLlm,
		true,
	);

	// 専用の接続先・モデル・APIキー・アイドル秒数を独立設定できる。
	const dedicatedConfig = readConfig({
		...baseEnv,
		SINCRO_AGENT_MEMORY_LLM_URL: "https://memory-llm.example.test/v1",
		SINCRO_AGENT_MEMORY_LLM_MODEL: "memory-large-model",
		SINCRO_AGENT_MEMORY_LLM_API_KEY: "sk-dedicated-memory-secret",
		SINCRO_AGENT_MEMORY_IDLE_SECONDS: "12.5",
	});
	assert.equal(dedicatedConfig.SINCRO_AGENT_MEMORY_IDLE_SECONDS, 12.5);
	assert.deepEqual(resolveMemoryLlmConfig(dedicatedConfig), {
		url: "https://memory-llm.example.test/v1",
		model: "memory-large-model",
		apiKey: "sk-dedicated-memory-secret",
		usesConversationLlm: false,
	});

	// 不正URL・URL内資格情報・不正APIキー・不正アイドル秒数は秘密値を含めず拒否する。
	for (const [key, value, secretFragment] of [
		["SINCRO_AGENT_MEMORY_LLM_URL", "file:/etc/secret-path", "secret-path"],
		[
			"SINCRO_AGENT_MEMORY_LLM_URL",
			"https://user:secret-pass@example.test/v1",
			"secret-pass",
		],
		["SINCRO_AGENT_MEMORY_LLM_MODEL", "   ", "   "],
		[
			"SINCRO_AGENT_MEMORY_LLM_API_KEY",
			"sk-secret-line1\nsk-secret-line2",
			"sk-secret-line1",
		],
		["SINCRO_AGENT_MEMORY_IDLE_SECONDS", "", ""],
		["SINCRO_AGENT_MEMORY_IDLE_SECONDS", "0", ""],
		["SINCRO_AGENT_MEMORY_IDLE_SECONDS", "-5", "-5"],
		["SINCRO_AGENT_MEMORY_IDLE_SECONDS", "86401", "86401"],
		["SINCRO_AGENT_MEMORY_IDLE_SECONDS", "private-idle", "private-idle"],
	] as const) {
		assert.throws(
			() => readConfig({ ...baseEnv, [key]: value }),
			(error: unknown) =>
				error instanceof Error &&
				error.message.includes(key) &&
				(secretFragment === "" || !error.message.includes(secretFragment)),
		);
	}
});

test("外部LLMの設定漏れと不正な値をキー名だけで拒否する", () => {
	const env = {
		SINCRO_AGENT_ADMIN_TOKEN: "test-only-token-with-at-least-32-characters",
		SINCRO_AGENT_LLM_MODEL: "test",
		SINCRO_AGENT_LLM_URL: "https://example.test/v1",
	};
	assert.equal(readConfig(env).SINCRO_LLM_ENGINE, "llama");
	for (const [key, value] of [
		["SINCRO_LLM_ENGINE", "unknown"],
		["SINCRO_AGENT_LLM_API_KEY", "  "],
		["SINCRO_AGENT_LLM_API_KEY", "private\nvalue"],
		["SINCRO_AGENT_LLM_URL", "http://LLAMA-SERVER:8080/v1"],
		["SINCRO_AGENT_LLM_URL", "https://user:private@example.test/v1"],
		["SINCRO_AGENT_LLM_URL", "https://example.test/v1#private"],
		["SINCRO_AGENT_LLM_URL", "invalid"],
	]) {
		assert.throws(
			() => readConfig({ ...env, SINCRO_LLM_ENGINE: "external", [key]: value }),
			{ message: `Invalid agent configuration: ${key}` },
		);
	}
});
