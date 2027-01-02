/** Composeから渡された設定を起動時に検証し、不足した認証や不正な数値設定での起動を拒否する。 */
import { z } from "zod";
import { buildChatCompletionsUrl } from "./familyMemory/consolidationLlmClient.js";
import {
	DEFAULT_MEMORY_IDLE_SECONDS,
	DEFAULT_MEMORY_PROMPT_TOKEN_BUDGET,
} from "./familyMemory/types.js";

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const POSITIVE_NUMBER_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const NO_NEWLINE_PATTERN = /^[^\r\n]*$/;
const MAX_MEMORY_IDLE_SECONDS = 86_400 as const;

const tokenBudgetSchema = z
	.string()
	.default(String(DEFAULT_MEMORY_PROMPT_TOKEN_BUDGET))
	.refine((value) => POSITIVE_INTEGER_PATTERN.test(value))
	.transform((value) => Number.parseInt(value, 10))
	.refine((value) => Number.isSafeInteger(value) && value >= 1);

const idleSecondsSchema = z
	.string()
	.default(String(DEFAULT_MEMORY_IDLE_SECONDS))
	.refine((value) => POSITIVE_NUMBER_PATTERN.test(value))
	.transform((value) => Number(value))
	.refine(
		(value) =>
			Number.isFinite(value) && value > 0 && value <= MAX_MEMORY_IDLE_SECONDS,
	);

const httpUrlSchema = z.string().refine((value) => {
	try {
		const parsed = new URL(value);
		return (
			["http:", "https:"].includes(parsed.protocol) &&
			!parsed.username &&
			!parsed.password &&
			!value.includes("#")
		);
	} catch {
		return false;
	}
});

const optionalHttpUrlSchema = z.preprocess(
	(value) => (value === "" ? undefined : value),
	httpUrlSchema.optional(),
);

const optionalModelNameSchema = z
	.string()
	.optional()
	.transform((value) =>
		value === undefined || value === "" ? undefined : value,
	)
	.refine(
		(value) =>
			value === undefined ||
			(NO_NEWLINE_PATTERN.test(value) && value.trim().length > 0),
	)
	.transform((value) => (value === undefined ? undefined : value.trim()));

const optionalApiKeySchema = z
	.string()
	.optional()
	.transform((value) =>
		value === undefined || value === "" ? undefined : value,
	)
	.refine(
		(value) =>
			value === undefined ||
			(NO_NEWLINE_PATTERN.test(value) && value.trim().length > 0),
	);

const schema = z.object({
	SINCRO_LOG_CONVERSATION_ENABLED: z
		.enum(["true", "false"])
		.default("true")
		.transform((value) => value === "true"),
	SINCRO_AGENT_ADMIN_TOKEN: z.string().min(32),
	SINCRO_LLM_ENGINE: z.enum(["llama", "external"]).default("llama"),
	SINCRO_AGENT_LLM_URL: httpUrlSchema,
	SINCRO_AGENT_LLM_API_KEY: optionalApiKeySchema,
	SINCRO_AGENT_LLM_MODEL: z.string().min(1),
	SINCRO_AGENT_DB_URL: z
		.string()
		.startsWith("file:")
		.default("file:/data/mastra.db"),
	SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET: tokenBudgetSchema,
	SINCRO_AGENT_MEMORY_LLM_URL: optionalHttpUrlSchema,
	SINCRO_AGENT_MEMORY_LLM_MODEL: optionalModelNameSchema,
	SINCRO_AGENT_MEMORY_LLM_API_KEY: optionalApiKeySchema,
	SINCRO_AGENT_MEMORY_IDLE_SECONDS: idleSecondsSchema,
});

/** 検証済みの AgentServer 起動設定。 */
export type AgentConfig = z.infer<typeof schema>;

/** 記憶統合ワーカーが使用する解決済み LLM 接続設定。 */
export type MemoryLlmConfig = {
	url: string;
	model: string;
	apiKey?: string;
	usesConversationLlm: boolean;
};

/** 設定値そのものをエラーに含めず、欠損・不正なキー名だけを管理者へ示す。 */
export function readConfig(env: NodeJS.ProcessEnv): AgentConfig {
	const result = schema.safeParse(env);
	if (!result.success) {
		throw new Error(
			`Invalid agent configuration: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
		);
	}
	// URL の構文検証後にホストを比較し、未変更の内部宛先に外部用キーを送らない。
	if (
		result.data.SINCRO_LLM_ENGINE === "external" &&
		new URL(result.data.SINCRO_AGENT_LLM_URL).hostname.replace(/\.$/, "") ===
			"llama-server"
	) {
		throw new Error("Invalid agent configuration: SINCRO_AGENT_LLM_URL");
	}
	return result.data;
}

/**
 * 記憶統合専用の LLM 設定を解決する。
 * 専用 URL・モデルが未指定の場合は会話用 `SINCRO_AGENT_LLM_*` を共用し、
 * 会話用 LLM と同一接続先かどうかの判定を返す。
 */
export function resolveMemoryLlmConfig(config: AgentConfig): MemoryLlmConfig {
	const url = config.SINCRO_AGENT_MEMORY_LLM_URL ?? config.SINCRO_AGENT_LLM_URL;
	const model =
		config.SINCRO_AGENT_MEMORY_LLM_MODEL ?? config.SINCRO_AGENT_LLM_MODEL;
	const usesConversationLlm =
		buildChatCompletionsUrl(url) ===
		buildChatCompletionsUrl(config.SINCRO_AGENT_LLM_URL);
	return {
		url,
		model,
		// 同一資源の競合判定とは分け、専用 URL が明示されたら別の認証境界として扱う。
		apiKey:
			config.SINCRO_AGENT_MEMORY_LLM_API_KEY ??
			(config.SINCRO_AGENT_MEMORY_LLM_URL === undefined
				? config.SINCRO_AGENT_LLM_API_KEY
				: undefined),
		usesConversationLlm,
	};
}
