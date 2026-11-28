/** 音声・実転写・原稿対照を独立した履歴で実行し、途中失敗も非公開の原本へ残す。 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { checkCancellation } from "./comparison-cancel.mjs";
import { checkEvidence } from "./comparison-evidence.mjs";
import { checkRequest, replaceAudioHistory } from "./comparison-history.mjs";
import { ComparisonRuntime } from "./comparison-runtime.mjs";

process.umask(0o077);
const [configPath] = process.argv.slice(2);
const config = z
	.object({
		output: z.string().min(1),
		fixture: z.string().min(1),
		cases: z.string().min(1),
		inputs: z.string().min(1),
		origin: z.url(),
		model: z.string().min(1),
		audioOrigin: z.url(),
		audioModel: z.string().min(1),
		modes: z.array(z.enum(["reference", "direct", "transcribed"])).min(1),
		transcribeAll: z.boolean().default(false),
		cancel: z.boolean().default(false),
		only: z.array(z.string()).optional(),
	})
	.parse(JSON.parse(await readFile(configPath, "utf8")));
const fixture = JSON.parse(await readFile(config.fixture, "utf8"));
const cases = JSON.parse(await readFile(config.cases, "utf8"));
const inputs = JSON.parse(await readFile(config.inputs, "utf8"));
await mkdir(config.output, { recursive: true, mode: 0o700 });
const runtime = new ComparisonRuntime(config, fixture);
const result = {
	config,
	fixture,
	transcriptions: {},
	sequences: [],
	started: Date.now(),
};
const save = () =>
	writeFile(join(config.output, "result.json"), JSON.stringify(result));

async function transcribe(name) {
	const record = { start: performance.now(), wall: Date.now() };
	const body = {
		model: config.audioModel,
		temperature: 0,
		seed: 123,
		max_tokens: 1024,
		cache_prompt: false,
		stream: false,
		chat_template_kwargs: { enable_thinking: false },
		messages: [
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "聞こえた日本語をそのまま文字に起こしてください",
					},
					...inputs[name].parts.map((part) => ({
						type: "input_audio",
						input_audio: { format: "wav", data: part.data },
					})),
				],
			},
		],
	};
	record.body = body;
	try {
		const response = await runtime.nativeFetch(
			`${config.audioOrigin}/v1/chat/completions`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(300000),
			},
		);
		record.status = response.status;
		record.response = await response.json();
		assert(response.ok, JSON.stringify(record.response));
		record.text = record.response.choices[0].message.content;
		assert(record.text?.trim(), "空の転写");
		assert.equal(
			record.response.choices[0].finish_reason,
			"stop",
			"転写が途中終了",
		);
	} catch (error) {
		record.error = String(error);
	}
	record.end = performance.now();
	return record;
}

async function runTurn(sequence, name, mode) {
	const turn = { name, mode, readyStart: performance.now() };
	sequence.turns.push(turn);
	try {
		turn.before = await runtime.snapshot(sequence.threadId);
		// 保存順の前提を確認する。壁時計が戻った場合は回復を待ち、モデルの遅延と分ける。
		const latest = Math.max(
			...turn.before.map((message) => new Date(message.createdAt).getTime()),
		);
		const waiting = performance.now();
		while (Date.now() <= latest) {
			assert(
				performance.now() - waiting < 10000,
				"壁時計が保存履歴の時刻まで回復しない",
			);
			await delay(50);
		}
		turn.clockWaitMs = performance.now() - waiting;
		turn.readyStart = performance.now();
		let content;
		if (mode === "reference") content = inputs[name].reference;
		else if (mode === "direct") content = inputs[name].parts;
		else {
			turn.transcription = await transcribe(name);
			assert(!turn.transcription.error, turn.transcription.error);
			content = turn.transcription.text;
		}
		await runtime.turn(
			sequence.threadId,
			content,
			turn,
			AbortSignal.timeout(300000),
		);
		assert(turn.finished && !turn.errors.length, "応答が正常に終了しなかった");
		checkRequest(turn, { fixture, content, history: sequence.history });
		turn.after = await runtime.snapshot(sequence.threadId);
		checkEvidence(turn);
		if (mode === "direct") {
			turn.transcription = await transcribe(name);
			assert(!turn.transcription.error, turn.transcription.error);
			await replaceAudioHistory(runtime, sequence.threadId, turn);
		}
		turn.readyEnd = performance.now();
		sequence.history = undefined;
	} catch (error) {
		turn.failure = String(error);
	}
	await save();
	return !turn.failure;
}

async function runSequences(mode) {
	for (const names of cases.sequences) {
		if (config.only && !config.only.includes(names[0])) continue;
		const history =
			names[0] === "name" ? fixture.history.slice(-2) : fixture.history;
		const sequence = {
			mode,
			names,
			history,
			threadId: await runtime.seed(history),
			turns: [],
		};
		result.sequences.push(sequence);
		for (const name of names) {
			if (!(await runTurn(sequence, name, mode))) break;
		}
	}
}

try {
	await runtime.start();
	// 全13音声の独立転写は会話の履歴を持たず、直接応答にも事前注入しない。
	if (config.transcribeAll) {
		for (const name of Object.keys(inputs)) {
			result.transcriptions[name] = await transcribe(name);
			await save();
		}
	}
	for (const mode of config.modes) await runSequences(mode);
	if (config.cancel) await checkCancellation(runtime, fixture, result);
} catch (error) {
	result.failure = String(error);
	process.exitCode = 1;
} finally {
	result.ended = Date.now();
	result.failures = result.sequences
		.flatMap((sequence) => sequence.turns)
		.filter((turn) => turn.failure).length;
	result.missing = result.sequences.reduce(
		(count, sequence) => count + sequence.names.length - sequence.turns.length,
		0,
	);
	if (result.failures || result.missing) process.exitCode = 1;
	result.calls = runtime.calls;
	result.requests = runtime.requests;
	await save();
	await runtime.close();
}
