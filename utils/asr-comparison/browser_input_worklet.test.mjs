/** 音声スレッドの出力と観測を照合し、部分送出を完送と誤認しない。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

test("端数を含むPCMが順序どおり出力され、実標本から有声音の位置を得る", () => {
	const messages = [];
	let Processor;
	const context = createContext({
		AudioWorkletProcessor: class {
			port = { postMessage: (value) => messages.push(value) };
		},
		currentFrame: 16000,
		sampleRate: 16000,
		registerProcessor(_name, implementation) {
			Processor = implementation;
		},
	});
	runInContext(
		readFileSync(
			new URL("./browser_input_worklet.js", import.meta.url),
			"utf8",
		),
		context,
	);
	const processor = new Processor();
	const pcm = Array.from({ length: 1701 }, (_, i) =>
		i === 0 || i === 1700 ? 0 : i,
	);
	processor.port.onmessage({ data: { id: 0, pcm } });
	const actual = [];
	for (let offset = 0; offset < pcm.length; offset += 128) {
		if (offset < 1664)
			assert.equal(
				messages.some((m) => m.ended),
				false,
			);
		const output = new Float32Array(128);
		processor.process([], [[output]]);
		actual.push(...output);
		context.currentFrame += 128;
	}
	assert.deepEqual(
		actual.slice(0, pcm.length),
		pcm.map((n) => n / 32768),
	);
	const result = messages.at(-1);
	assert.equal(result.processed_samples, pcm.length);
	assert.equal(result.ended, true);
	assert.equal(result.first_voiced_audio_ms, (16000 + 128) / 16);
	assert.equal(result.last_voiced_audio_ms, (16000 + 1699) / 16);
	assert.equal(result.voiced_samples, 1572);
});
