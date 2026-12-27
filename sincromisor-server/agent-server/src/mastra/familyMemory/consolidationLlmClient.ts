/**
 * 記憶統合専用の OpenAI 互換 `/chat/completions` クライアントを提供する。
 *
 * 会話用 `llama-server` 共用時と外部 OpenAI 互換 API 指定時の双方に対応し、
 * タイムアウト・有界リトライ・`AbortSignal` キャンセルを内包する。
 * API キー・URL クエリ・応答本文はエラーメッセージやログへ一切露出させない。
 */
import { z } from "zod";
import {
	type ConsolidationChatMessage,
	CONSOLIDATION_OUTPUT_TOKENS,
} from "./consolidationPrompt.js";

/** 記憶統合 LLM 呼出し1回あたりの既定タイムアウト（ミリ秒）。 */
export const DEFAULT_CONSOLIDATION_TIMEOUT_MS = 30_000 as const;
/** 一時的障害時の既定リトライ回数上限。過度な再試行によるスロット圧迫や課金を防ぐ。 */
export const DEFAULT_CONSOLIDATION_MAX_RETRIES = 1 as const;
/** リトライ間の既定待機時間（ミリ秒）。 */
export const DEFAULT_CONSOLIDATION_RETRY_DELAY_MS = 500 as const;

const MAX_RESPONSE_BYTES = 262_144 as const;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

/** 記憶統合 LLM 呼出しの失敗分類。 */
export type ConsolidationLlmErrorReason =
	| "timeout"
	| "cancelled"
	| "http_503"
	| "http_failure"
	| "connection_failed"
	| "invalid_response";

/**
 * 記憶統合用 LLM 呼出しの失敗を表す安全なエラー型。
 * `failureDiagnostics.ts` が参照する `name` / `statusCode` / `code` のみを保持し、
 * 認証キー・接続先 URL・応答本文を含めない。
 */
export class ConsolidationLlmError extends Error {
	readonly reason: ConsolidationLlmErrorReason;
	readonly statusCode?: number;
	readonly retryable: boolean;

	constructor({
		reason,
		message,
		statusCode,
		retryable,
		name,
	}: {
		reason: ConsolidationLlmErrorReason;
		message: string;
		statusCode?: number;
		retryable: boolean;
		name?: string;
	}) {
		super(message);
		this.name = name ?? "Error";
		this.reason = reason;
		this.statusCode = statusCode;
		this.retryable = retryable;
	}
}

/** 記憶統合用 LLM クライアントの最小境界。 */
export type ConsolidationLlmClient = {
	generatePatch: (input: {
		messages: readonly ConsolidationChatMessage[];
		signal?: AbortSignal;
	}) => Promise<string>;
};

/** 記憶統合用 LLM クライアントの生成設定。 */
export type ConsolidationLlmClientOptions = {
	url: string;
	model: string;
	apiKey?: string;
	timeoutMs?: number;
	maxRetries?: number;
	retryDelayMs?: number;
	fetchImpl?: typeof fetch;
};

const chatCompletionResponseSchema = z.object({
	choices: z
		.array(
			z.object({
				message: z.object({
					content: z.string(),
				}),
			}),
		)
		.min(1),
});

/**
 * ベース URL から OpenAI 互換 `/chat/completions` エンドポイント URL を構築する。
 * 末尾の `/` 有無や `/v1` の有無を吸収し、既に `/chat/completions` で終わる場合はそのまま使う。
 */
export function buildChatCompletionsUrl(baseUrl: string): string {
	const parsed = new URL(baseUrl);
	const trimmedPath = parsed.pathname.replace(/\/+$/, "");
	if (trimmedPath.endsWith("/chat/completions")) {
		parsed.pathname = trimmedPath;
	} else if (trimmedPath.endsWith("/v1")) {
		parsed.pathname = `${trimmedPath}/chat/completions`;
	} else {
		parsed.pathname = `${trimmedPath}/v1/chat/completions`;
	}
	return parsed.toString();
}

function createAbortError(): ConsolidationLlmError {
	return new ConsolidationLlmError({
		reason: "cancelled",
		message: "Memory consolidation LLM request was cancelled",
		retryable: false,
		name: "AbortError",
	});
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(createAbortError());
	}
	if (ms <= 0) return Promise.resolve();
	return new Promise<void>((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			reject(createAbortError());
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

async function readBoundedText(response: Response): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) {
		const text = await response.text();
		if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
			throw new ConsolidationLlmError({
				reason: "invalid_response",
				message: "Memory consolidation LLM response exceeded size limit",
				retryable: false,
			});
		}
		return text;
	}
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > MAX_RESPONSE_BYTES) {
				await reader.cancel();
				throw new ConsolidationLlmError({
					reason: "invalid_response",
					message: "Memory consolidation LLM response exceeded size limit",
					retryable: false,
				});
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks).toString("utf8");
}

function classifyFetchFailure(
	error: unknown,
	callerSignal: AbortSignal | undefined,
	timedOut: boolean,
): ConsolidationLlmError {
	if (error instanceof ConsolidationLlmError) return error;
	if (callerSignal?.aborted) return createAbortError();
	if (timedOut) {
		return new ConsolidationLlmError({
			reason: "timeout",
			message: "Memory consolidation LLM request timed out",
			retryable: true,
			name: "TimeoutError",
		});
	}
	return new ConsolidationLlmError({
		reason: "connection_failed",
		message: "Memory consolidation LLM connection failed",
		retryable: true,
	});
}

function parseCompletionEnvelope(bodyText: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(bodyText);
	} catch {
		throw new ConsolidationLlmError({
			reason: "invalid_response",
			message: "Memory consolidation LLM returned non-JSON envelope",
			retryable: false,
		});
	}
	const validated = chatCompletionResponseSchema.safeParse(parsed);
	if (!validated.success) {
		throw new ConsolidationLlmError({
			reason: "invalid_response",
			message: "Memory consolidation LLM response missed choices content",
			retryable: false,
		});
	}
	return validated.data.choices[0].message.content;
}

async function executeSingleAttempt({
	endpointUrl,
	model,
	apiKey,
	messages,
	timeoutMs,
	callerSignal,
	fetchImpl,
}: {
	endpointUrl: string;
	model: string;
	apiKey?: string;
	messages: readonly ConsolidationChatMessage[];
	timeoutMs: number;
	callerSignal?: AbortSignal;
	fetchImpl: typeof fetch;
}): Promise<string> {
	if (callerSignal?.aborted) throw createAbortError();

	const attemptController = new AbortController();
	let timedOut = false;
	const onCallerAbort = () => attemptController.abort();
	callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
	const timer = setTimeout(() => {
		timedOut = true;
		attemptController.abort();
	}, timeoutMs);

	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		...(apiKey !== undefined ? { Authorization: `Bearer ${apiKey}` } : {}),
	};

	try {
		const response = await fetchImpl(endpointUrl, {
			method: "POST",
			redirect: "error",
			headers,
			body: JSON.stringify({
				model,
				messages,
				temperature: 0.1,
				max_tokens: CONSOLIDATION_OUTPUT_TOKENS,
				stream: false,
				response_format: { type: "json_object" },
			}),
			signal: attemptController.signal,
		});
		if (!response.ok) {
			// 未読ボディによるソケットリークを防ぐためエラー応答も破棄する。
			await response.body?.cancel().catch(() => {});
			throw new ConsolidationLlmError({
				reason: response.status === 503 ? "http_503" : "http_failure",
				message: `Memory consolidation LLM returned HTTP ${response.status}`,
				statusCode: response.status,
				retryable: RETRYABLE_HTTP_STATUSES.has(response.status),
			});
		}
		return parseCompletionEnvelope(await readBoundedText(response));
	} catch (error) {
		throw classifyFetchFailure(error, callerSignal, timedOut);
	} finally {
		clearTimeout(timer);
		callerSignal?.removeEventListener("abort", onCallerAbort);
	}
}

/**
 * 記憶統合専用の OpenAI 互換 LLM クライアントを生成する。
 * タイムアウト・有界リトライ・`AbortSignal` 中断を備え、秘密値をエラーへ含めない。
 */
export function createConsolidationLlmClient(
	options: ConsolidationLlmClientOptions,
): ConsolidationLlmClient {
	const endpointUrl = buildChatCompletionsUrl(options.url);
	const timeoutMs = options.timeoutMs ?? DEFAULT_CONSOLIDATION_TIMEOUT_MS;
	const maxRetries = options.maxRetries ?? DEFAULT_CONSOLIDATION_MAX_RETRIES;
	const retryDelayMs =
		options.retryDelayMs ?? DEFAULT_CONSOLIDATION_RETRY_DELAY_MS;
	const fetchImpl = options.fetchImpl ?? fetch;

	return {
		async generatePatch({ messages, signal }): Promise<string> {
			let lastError: ConsolidationLlmError | undefined;
			for (let attempt = 0; attempt <= maxRetries; attempt++) {
				try {
					return await executeSingleAttempt({
						endpointUrl,
						model: options.model,
						apiKey: options.apiKey,
						messages,
						timeoutMs,
						callerSignal: signal,
						fetchImpl,
					});
				} catch (error) {
					const llmError =
						error instanceof ConsolidationLlmError
							? error
							: classifyFetchFailure(error, signal, false);
					lastError = llmError;
					if (!llmError.retryable || attempt >= maxRetries || signal?.aborted) {
						throw llmError;
					}
					await waitAbortable(retryDelayMs, signal);
				}
			}
			throw (
				lastError ??
				new ConsolidationLlmError({
					reason: "connection_failed",
					message: "Memory consolidation LLM request failed",
					retryable: false,
				})
			);
		},
	};
}
