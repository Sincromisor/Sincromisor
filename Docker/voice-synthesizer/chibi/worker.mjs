/** 日本語の読みと合成を常駐させ、Irodoriと同じJSON Lines形式でPCMを返す。 */
import { once } from "node:events";
import { createInterface } from "node:readline";
import { loadSpeaker } from "./load.mjs";

const speaker = await loadSpeaker(process.argv[2]);
if (speaker.sampleRate !== 24000) throw new Error("Unsupported sample rate");

/** パイプが詰まったときは次の区間を作る前に送信を待つ。 */
async function send(value) {
	if (!process.stdout.write(`${JSON.stringify(value)}\n`))
		await once(process.stdout, "drain");
}

function sample(value) {
	return Math.round(Math.max(-1, Math.min(1, value)) * 32767);
}

/** 線形補間で各標本を2標本にし、区間境界でも次の標本を参照する。 */
async function synthesize({ id, voice, text, type }) {
	if (type !== "synthesize" || !speaker.voices.includes(voice))
		throw new Error("Invalid request");
	const { audio } = speaker.speak(text, { voice });
	if (!audio.length) throw new Error("Empty result");
	let seq = 0;
	for (let start = 0; start < audio.length; start += 24000) {
		const count = Math.min(24000, audio.length - start);
		const pcm = Buffer.alloc(count * 4);
		for (let i = 0; i < count; i++) {
			const current = audio[start + i];
			const next = audio[start + i + 1] ?? current;
			pcm.writeInt16LE(sample(current), 4 * i);
			pcm.writeInt16LE(sample((current + next) / 2), 4 * i + 2);
		}
		await send({ type: "chunk", id, seq, pcm: pcm.toString("base64") });
		seq++;
	}
	await send({ type: "end", id, samples: audio.length * 2, stop: "complete" });
}

await send({
	type: "ready",
	protocol: 4,
	model: { sample_rate: 48000, voices: speaker.voices },
});
for await (const line of createInterface({
	input: process.stdin,
	crlfDelay: Infinity,
})) {
	let request;
	try {
		request = JSON.parse(line);
		await synthesize(request);
	} catch {
		// 例外に入力本文を含むことがあるため、要求番号以外を転記しない。
		await send({ type: "error", id: request?.id });
	}
}
