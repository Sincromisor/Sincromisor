/** 本比較と同じストリーム採取を通し、実MCPの取消と次の会話の回復を確認する。 */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function checkCancellation(runtime, fixture, result) {
	const record = { control: {}, interrupted: {}, recovered: {} };
	result.cancellation = record;
	const explicit = fixture.capability_control.input;
	const seed = () => runtime.seed(fixture.history);
	await runtime.turn(await seed(), explicit, record.control);
	assert.deepEqual(
		record.control.calls.map((call) => call.args),
		[fixture.capability_control.expected_tool.arguments],
	);
	runtime.hold = true;
	const before = runtime.calls.length;
	const requestCount = runtime.requests.length;
	const abort = new AbortController();
	const pending = runtime
		.turn(await seed(), explicit, record.interrupted, abort.signal)
		.catch((error) => {
			if (!abort.signal.aborted) throw error;
		});
	try {
		for (let i = 0; i < 600 && runtime.calls.length === before; i++) {
			if (await Promise.race([pending.then(() => true), delay(50, false)]))
				break;
		}
		assert.equal(runtime.calls.length, before + 1);
	} finally {
		abort.abort();
		await pending;
		runtime.hold = false;
	}
	for (let i = 0; i < 320 && !runtime.settled; i++) await delay(50);
	record.cancelled = runtime.cancelled;
	record.invocations = runtime.calls.length - before;
	record.requests = runtime.requests.length - requestCount;
	assert.equal(record.cancelled, true);
	assert.equal(record.invocations, 1);
	assert.equal(record.requests, 1);
	assert(record.interrupted.calls.every((call) => call.result === undefined));
	await runtime.turn(await seed(), explicit, record.recovered);
	assert.deepEqual(
		record.recovered.calls.map((call) => call.args),
		[fixture.capability_control.expected_tool.arguments],
	);
	assert(record.recovered.finished && !record.recovered.errors.length);
}
