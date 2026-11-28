import assert from "node:assert/strict";
import { test } from "node:test";
import { readEvents } from "./comparison-stream.mjs";

test("UTF-8とSSE行が分割されても、空白や思考を本文の開始にしない", async () => {
	const events = [
		{ choices: [{ delta: { reasoning_content: "思考" } }] },
		{ choices: [{ delta: { content: " \n" } }] },
		{ choices: [{ delta: { content: "虹" } }] },
		{ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
	];
	const bytes = new TextEncoder().encode(
		`${events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("")}data: [DONE]`,
	);
	const response = new Response(
		new ReadableStream({
			start(controller) {
				for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
				controller.close();
			},
		}),
	);
	const record = await readEvents(response, {});
	assert.deepEqual(
		record.events.map(({ event }) => event),
		events,
	);
	assert.equal(record.firstBody, record.events[2].at);
	assert(record.end >= record.firstBody);
});

test("本文の途中で接続が切れても部分本文と失敗を残す", async () => {
	let sent = false;
	const response = new Response(
		new ReadableStream({
			pull(controller) {
				if (sent) controller.error(Error("途中切断"));
				else {
					controller.enqueue(
						new TextEncoder().encode(
							'data: {"type":"text-delta","payload":{"text":"途中"}}\n\n',
						),
					);
					sent = true;
				}
			},
		}),
	);
	const record = {};
	await assert.rejects(readEvents(response, record), /途中切断/);
	assert.equal(record.events.length, 1);
	assert.equal(record.firstBody, record.events[0].at);
	assert.match(record.error, /途中切断/);
	assert(record.end >= record.firstBody);
});
