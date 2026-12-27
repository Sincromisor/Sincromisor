/** HTTP応答の正常終端および投機的生成の確定採用まで会話メッセージの保存を保留する。 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { MemoryStorage } from "@mastra/core/storage";

type Save = Parameters<MemoryStorage["saveMessages"]>[0];

/** 確定コミット完了直後に呼び出すコールバック型。未確定・破棄ストリームでは呼ばれない。 */
export type OnMessagesCommitted = (
	messages: Save["messages"],
) => Promise<void>;

type Pending = {
	thread: string;
	speculativeId?: string;
	saves: Save[];
	finished: boolean;
	promoteToCommit: boolean;
	discarded: boolean;
	onCommitted?: OnMessagesCommitted;
};

type StagedEntry = {
	speculativeId: string;
	saves: Save[];
	expiresAtMs: number;
	onCommitted?: OnMessagesCommitted;
};

/** 投機的生成の採用結果。進行中への予約か完了済みコミットかを区別する。 */
export type SpeculativeCommitResult = {
	committed: boolean;
	pending: boolean;
};

/** 投機的生成の破棄結果。対象が存在し破棄したかを表す。 */
export type SpeculativeDiscardResult = {
	discarded: boolean;
};

/** `wrapStream` が参照・差し替えする最小 HTTP コンテキスト境界。 */
export type StreamResponseContext = {
	req: { raw: { signal: AbortSignal } };
	res: Response;
};

/** 同一thread直列化と投機的生成のステージング保護を提供する境界。 */
export type StreamMemoryGuard = {
	wrapStream: (
		c: StreamResponseContext,
		next: () => Promise<void>,
		thread: string,
		speculativeId?: string,
		onCommitted?: OnMessagesCommitted,
	) => Promise<void>;
	commitSpeculative: (
		thread: string,
		speculativeId: string,
	) => Promise<SpeculativeCommitResult>;
	discardSpeculative: (
		thread: string,
		speculativeId: string,
	) => SpeculativeDiscardResult;
	getActiveStreamCount: () => number;
	waitForIdleStreams: (signal?: AbortSignal) => Promise<void>;
};

// ステージングの保持期限（ms）と全体件数上限。通常確定は3秒以内だが安全余裕を持ちつつメモリ上限を守る。
const STAGED_TTL_MS = 60_000;
const STAGED_MAX_ENTRIES = 256;

const SPECULATIVE_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;

/** 投機的生成IDの形式とセッション接頭辞一致を検証する。 */
export function isValidSpeculativeId(
	speculativeId: string,
	sessionId: string,
): boolean {
	if (!sessionId || !SPECULATIVE_ID_PATTERN.test(speculativeId)) return false;
	return speculativeId.startsWith(`${sessionId}:`);
}

function deduplicateMessages(saves: Save[]): Save["messages"] {
	const messages = new Map<string, Save["messages"][number]>();
	for (const args of saves) {
		for (const message of args.messages) {
			messages.set(message.id, message);
		}
	}
	return [...messages.values()];
}

/** SSEデータ行からストリーム完了・失敗イベントを判定する。 */
function inspectSseEventLine(line: string): "complete" | "failed" | undefined {
	if (!line.startsWith("data: ")) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(line.slice(6));
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return undefined;
	}
	const type = "type" in parsed ? parsed.type : undefined;
	if (type === "finish") {
		return isSuccessfulFinishEvent(parsed) ? "complete" : "failed";
	}
	if (type === "error" || type === "abort") return "failed";
	return undefined;
}

/** SSEのfinishイベントが異常終端や継続途中ではなく正常停止（stop）で完了したかを判定する。 */
function isSuccessfulFinishEvent(event: object): boolean {
	if (!("payload" in event)) return true;
	const payload = event.payload;
	if (!payload || typeof payload !== "object" || !("stepResult" in payload)) {
		return true;
	}
	const stepResult = payload.stepResult;
	if (!stepResult || typeof stepResult !== "object") {
		return false;
	}
	const reason = "reason" in stepResult ? stepResult.reason : undefined;
	const isContinued =
		"isContinued" in stepResult ? stepResult.isContinued : undefined;
	return reason === "stop" && isContinued !== true;
}

/** 同一threadの生成を直列化し、非同期処理内の保存を応答の生存期間と採用境界に結び付ける。 */
export function protectStreamMemory(
	store: Pick<MemoryStorage, "saveMessages">,
	now: () => number = Date.now,
): StreamMemoryGuard {
	const context = new AsyncLocalStorage<Pending>();
	const save = store.saveMessages.bind(store);
	const threads = new Map<string, Promise<void>>();
	const inFlightByThread = new Map<string, Pending>();
	const stagedByThread = new Map<string, StagedEntry>();
	let activeStreamCount = 0;
	const idleWaiters = new Set<() => void>();

	const notifyIdleWaiters = () => {
		if (activeStreamCount > 0 || idleWaiters.size === 0) return;
		const waiters = [...idleWaiters];
		idleWaiters.clear();
		for (const wake of waiters) wake();
	};

	const waitForIdleStreams = (signal?: AbortSignal): Promise<void> => {
		if (activeStreamCount === 0) return Promise.resolve();
		if (signal?.aborted) {
			const abortError = new Error("Aborted while waiting for idle streams");
			abortError.name = "AbortError";
			return Promise.reject(abortError);
		}
		return new Promise<void>((resolve, reject) => {
			const onIdle = () => {
				signal?.removeEventListener("abort", onAbort);
				resolve();
			};
			const onAbort = () => {
				idleWaiters.delete(onIdle);
				const abortError = new Error("Aborted while waiting for idle streams");
				abortError.name = "AbortError";
				reject(abortError);
			};
			idleWaiters.add(onIdle);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	};

	store.saveMessages = async (args) => {
		const pending = context.getStore();
		if (
			!pending ||
			!args.messages.every((msg) => msg.threadId === pending.thread)
		) {
			return save(args);
		}
		if (!pending.finished) pending.saves.push(args);
		return { messages: args.messages };
	};

	const pruneStaged = (currentMs: number) => {
		for (const [key, entry] of stagedByThread) {
			if (entry.expiresAtMs <= currentMs) stagedByThread.delete(key);
		}
		while (stagedByThread.size > STAGED_MAX_ENTRIES) {
			const oldestKey = stagedByThread.keys().next().value;
			if (oldestKey === undefined) break;
			stagedByThread.delete(oldestKey);
		}
	};

	const stageSaves = (
		thread: string,
		speculativeId: string,
		saves: Save[],
		onCommitted?: OnMessagesCommitted,
	) => {
		const currentMs = now();
		pruneStaged(currentMs);
		stagedByThread.delete(thread);
		stagedByThread.set(thread, {
			speculativeId,
			saves,
			expiresAtMs: currentMs + STAGED_TTL_MS,
			onCommitted,
		});
		pruneStaged(currentMs);
	};

	const persistCommitted = async (
		saves: Save[],
		onCommitted?: OnMessagesCommitted,
	): Promise<void> => {
		const deduplicated = deduplicateMessages(saves);
		await save({ messages: deduplicated });
		if (onCommitted) await onCommitted(deduplicated);
	};

	const runSerialized = async <T>(
		thread: string,
		fn: () => Promise<T>,
	): Promise<T> => {
		const previous = threads.get(thread);
		let release!: () => void;
		const turn = new Promise<void>((resolve) => {
			release = resolve;
		});
		threads.set(thread, turn);
		await previous;
		try {
			return await fn();
		} finally {
			if (threads.get(thread) === turn) threads.delete(thread);
			release();
		}
	};

	const wrapStream = async (
		c: StreamResponseContext,
		next: () => Promise<void>,
		thread: string,
		speculativeId?: string,
		onCommitted?: OnMessagesCommitted,
	) => {
		const previous = threads.get(thread);
		let release!: () => void;
		const turn = new Promise<void>((resolve) => {
			release = resolve;
		});
		threads.set(thread, turn);
		activeStreamCount += 1;
		let streamReleased = false;
		const releaseActiveStream = () => {
			if (streamReleased) return;
			streamReleased = true;
			activeStreamCount -= 1;
			notifyIdleWaiters();
		};
		await previous;
		// 新しい生成（通常・投機問わず）が始まった時点で、未コミットの旧ステージングを自動破棄する。
		stagedByThread.delete(thread);
		const pending: Pending = {
			thread,
			speculativeId,
			saves: [],
			finished: false,
			promoteToCommit: false,
			discarded: false,
			onCommitted,
		};
		if (speculativeId) inFlightByThread.set(thread, pending);
		const finish = async (commit: boolean) => {
			if (pending.finished) return;
			pending.finished = true;
			if (inFlightByThread.get(thread) === pending) {
				inFlightByThread.delete(thread);
			}
			try {
				if (commit && !pending.discarded && pending.saves.length) {
					if (!speculativeId || pending.promoteToCommit) {
						await persistCommitted(pending.saves, pending.onCommitted);
					} else {
						stageSaves(
							thread,
							speculativeId,
							pending.saves,
							pending.onCommitted,
						);
					}
				}
			} finally {
				pending.saves = [];
				if (threads.get(thread) === turn) threads.delete(thread);
				release();
				releaseActiveStream();
			}
		};
		try {
			await context.run(pending, next);
			const original = c.res;
			const originalBody = original.body;
			if (!originalBody || !original.ok) {
				await finish(false);
				return;
			}
			const reader = originalBody.getReader();
			const decoder = new TextDecoder();
			let tail = "";
			let complete = false;
			let failed = false;
			const body = new ReadableStream<Uint8Array>({
				async pull(controller) {
					try {
						const result = await context.run(pending, () => reader.read());
						if (result.done) {
							await finish(complete && !failed && !c.req.raw.signal.aborted);
							controller.close();
							return;
						}
						tail += decoder.decode(result.value, { stream: true });
						const lines = tail.split("\n");
						tail = lines.pop() ?? "";
						for (const line of lines) {
							const signal = inspectSseEventLine(line);
							if (signal === "complete") complete = true;
							else if (signal === "failed") failed = true;
						}
						controller.enqueue(result.value);
					} catch (error) {
						await finish(false);
						controller.error(error);
					}
				},
				async cancel(reason) {
					try {
						await reader.cancel(reason);
					} finally {
						await finish(false);
					}
				},
			});
			c.res = new Response(body, original);
		} catch (error) {
			await finish(false);
			throw error;
		}
	};

	const commitSpeculative = async (
		thread: string,
		speculativeId: string,
	): Promise<SpeculativeCommitResult> => {
		// 進行中の投機要求ならthreadsロックを待たずに正常終端時コミットを予約し、デッドロックを防ぐ。
		const active = inFlightByThread.get(thread);
		if (
			active &&
			active.speculativeId === speculativeId &&
			!active.finished &&
			!active.discarded
		) {
			active.promoteToCommit = true;
			return { committed: true, pending: true };
		}
		pruneStaged(now());
		const entry = stagedByThread.get(thread);
		if (!entry || entry.speculativeId !== speculativeId) {
			return { committed: false, pending: false };
		}
		// ステージングから原子的に取り出してからthreads直列化内で保存し、二重コミットを防ぐ。
		stagedByThread.delete(thread);
		await runSerialized(thread, async () => {
			if (entry.saves.length > 0) {
				await persistCommitted(entry.saves, entry.onCommitted);
			}
		});
		return { committed: true, pending: false };
	};

	const discardSpeculative = (
		thread: string,
		speculativeId: string,
	): SpeculativeDiscardResult => {
		let discarded = false;
		const active = inFlightByThread.get(thread);
		if (active && active.speculativeId === speculativeId && !active.finished) {
			active.promoteToCommit = false;
			active.discarded = true;
			discarded = true;
		}
		const entry = stagedByThread.get(thread);
		if (entry && entry.speculativeId === speculativeId) {
			stagedByThread.delete(thread);
			discarded = true;
		}
		return { discarded };
	};

	return {
		wrapStream,
		commitSpeculative,
		discardSpeculative,
		getActiveStreamCount: () => activeStreamCount,
		waitForIdleStreams,
	};
}
