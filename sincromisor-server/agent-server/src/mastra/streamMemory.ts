/** HTTP応答の正常終端まで会話メッセージの保存を保留する。 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { MemoryStorage } from "@mastra/core/storage";
import type { ContextWithMastra } from "@mastra/core/server";

type Save = Parameters<MemoryStorage["saveMessages"]>[0];
type Pending = {
	thread: string;
	saves: Save[];
	finished: boolean;
};

/** 同一threadの生成を直列化し、非同期処理内の保存を応答の生存期間に結び付ける。 */
export function protectStreamMemory(store: MemoryStorage) {
	const context = new AsyncLocalStorage<Pending>();
	const save = store.saveMessages.bind(store);
	const threads = new Map<string, Promise<void>>();
	store.saveMessages = async (args) => {
		const pending = context.getStore();
		if (
			!pending ||
			!args.messages.every((msg) => msg.threadId === pending.thread)
		)
			return save(args);
		if (!pending.finished) pending.saves.push(args);
		return { messages: args.messages };
	};

	return async (
		c: ContextWithMastra,
		next: () => Promise<void>,
		thread: string,
	) => {
		const previous = threads.get(thread);
		let release!: () => void;
		const turn = new Promise<void>((resolve) => {
			release = resolve;
		});
		threads.set(thread, turn);
		await previous;
		const pending: Pending = { thread, saves: [], finished: false };
		const finish = async (commit: boolean) => {
			if (pending.finished) return;
			pending.finished = true;
			try {
				if (commit && pending.saves.length) {
					const messages = new Map<string, Save["messages"][number]>();
					for (const args of pending.saves)
						for (const message of args.messages)
							messages.set(message.id, message);
					await save({ messages: [...messages.values()] });
				}
			} finally {
				pending.saves = [];
				if (threads.get(thread) === turn) threads.delete(thread);
				release();
			}
		};
		try {
			await context.run(pending, next);
			if (!c.res.body || !c.res.ok) {
				await finish(false);
				return;
			}
			const original = c.res;
			const reader = original.body!.getReader();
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
							if (!line.startsWith("data: ")) continue;
							try {
								const event = JSON.parse(line.slice(6));
								if (event.type === "finish") complete = true;
								if (event.type === "error" || event.type === "abort")
									failed = true;
							} catch {
								/* 終端マーカーはJSONではない。 */
							}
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
}
