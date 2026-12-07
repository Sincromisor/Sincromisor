/** 実サービスへの疑似マイク再生を実行し、この試行の原本を指定先のみに保存する。 */
import { createHash, randomUUID } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { z } from "zod";
import { browserTestUse } from "../../playwright.browser.ts";
import { installInputProbe } from "./browser_input_probe.ts";
import { installBrowserProbe } from "./browser_page_probe.ts";

const SampleRate = 16_000;
const manifestSchema = z.record(
	z.string(),
	z.object({
		samples: z.number().int().positive(),
		speech_start: z.number().int().nonnegative(),
		last_voiced_sample: z.number().int().nonnegative(),
		pcm_sha256: z.string().regex(/^[a-f0-9]{64}$/),
	}),
);

async function loadClips(directory: string, fixtures: string[]) {
	const manifest = manifestSchema.parse(
		JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")),
	);
	return Promise.all(
		fixtures.map(async (fixture) => {
			const input = manifest[fixture];
			if (
				!input ||
				input.speech_start > input.last_voiced_sample ||
				input.last_voiced_sample >= input.samples
			) {
				throw new Error("Invalid fixture sample positions");
			}
			const wave = await readFile(join(directory, `${fixture}.wav`));
			const pcm = wave.subarray(44);
			if (
				wave.length !== 44 + input.samples * 2 ||
				wave.toString("ascii", 0, 4) !== "RIFF" ||
				wave.toString("ascii", 8, 16) !== "WAVEfmt " ||
				wave.readUInt32LE(16) !== 16 ||
				wave.readUInt16LE(20) !== 1 ||
				wave.readUInt16LE(22) !== 1 ||
				wave.readUInt32LE(24) !== SampleRate ||
				wave.readUInt16LE(34) !== 16 ||
				wave.toString("ascii", 36, 40) !== "data" ||
				wave.readUInt32LE(40) !== pcm.length ||
				createHash("sha256").update(pcm).digest("hex") !== input.pcm_sha256
			)
				throw new Error("Fixture WAV does not match the manifest");
			return {
				fixture,
				input: {
					...input,
					voiced_samples: Array.from({ length: input.samples }, (_, i) =>
						pcm.readInt16LE(i * 2),
					).filter((n) => Math.abs(n) >= 128).length,
				},
				pcm: Array.from({ length: input.samples }, (_, index) =>
					pcm.readInt16LE(index * 2),
				),
			};
		}),
	);
}

async function startSession(page: Page, origin: URL): Promise<string> {
	const setup = {
		sampleRate: SampleRate,
		worklet: await readFile(
			new URL("./browser_input_worklet.js", import.meta.url),
			"utf8",
		),
	};
	// addInitScript同士の実行順には依存せず、入力グラフを作ってから観測器を設置する。
	await page.addInitScript({
		content: `(${installInputProbe.toString()})(${JSON.stringify(setup)});(${installBrowserProbe.toString()})();`,
	});
	await page.goto(new URL("/simple-vrm/index.html?talkMode=chat", origin).href);
	const offer = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/offer") &&
			response.request().method() === "POST" &&
			response.ok(),
		{ timeout: 60_000 },
	);
	await Promise.all([
		offer,
		page.getByRole("button", { name: "開始", exact: true }).click({ timeout: 20_000 }),
	]);
	const response = await offer;
	z.object({ talk_mode: z.literal("chat") }).parse(
		response.request().postDataJSON(),
	);
	const answer = z
		.object({ session_id: z.string().min(1) })
		.parse(await response.json());
	return answer.session_id;
}

/** 往復で挟んだNode時計の中点をブラウザーの単調時刻に対応付ける。 */
async function sampleClock(page: Page) {
	const wall = Date.now();
	const start = process.hrtime.bigint();
	const browser = await page.evaluate(() => ({
		browser_time_origin_ms: performance.timeOrigin,
		browser_ms: performance.now(),
	}));
	const span = Number(process.hrtime.bigint() - start) / 1_000_000;
	const wallEnd = Date.now();
	return {
		...browser,
		node_wall_ms: wall + span / 2,
		host_monotonic_ms: Number(start) / 1_000_000 + span / 2,
		round_trip_ms: span,
		wall_discontinuity_ms: wallEnd - wall - span,
	};
}

/** レンダラー・制御プロセスの待ちが最も短い往復を時計対応に使う。 */
async function synchronizeClock(page: Page) {
	let best = await sampleClock(page);
	for (let attempt = 1; attempt < 5; attempt++) {
		const sample = await sampleClock(page);
		if (sample.round_trip_ms < best.round_trip_ms) best = sample;
	}
	return best;
}

const args = process.argv.slice(2);
const overlap = args.includes("--overlap");
const fakeAudioOutput = args.includes("--fake-audio-output");
const overlapOnPhrase = args.includes("--overlap-on-phrase");
const [origin, inputDirectory, outputPath, ...requested] = args.filter(
	(a) =>
		!["--overlap", "--fake-audio-output", "--overlap-on-phrase"].includes(a),
);
const fixtures = requested.length ? requested : ["name", "recall"];
if (
	!origin ||
	!inputDirectory ||
	!outputPath ||
	fixtures.length < 1 ||
	fixtures.length > 3 ||
	(overlap && fixtures.length !== 2) ||
	fixtures.some((fixture) => !/^[a-z\d]+(?:-[a-z\d]+)*$/.test(fixture))
) {
	throw new Error(
		"Usage: browser_probe.ts <origin> <fixture-directory> <private-output.json> [<first-fixture> <second-fixture> <third-fixture>]",
	);
}
const url = new URL(origin);
if (
	url.username ||
	url.password ||
	url.pathname !== "/" ||
	url.search ||
	url.hash
) {
	throw new Error("Provide a dedicated test origin without credentials");
}
const clips = await loadClips(inputDirectory, fixtures);
const output = await open(outputPath, "wx", 0o600);

async function run(): Promise<void> {
	const browser = await chromium.launch({
		channel: browserTestUse.channel,
		chromiumSandbox: browserTestUse.launchOptions.chromiumSandbox,
		args: [
			"--use-fake-device-for-media-stream",
			"--use-fake-ui-for-media-stream",
			// 物理出力を測らない場合も、ブラウザーのPCM再生処理は動かす。
			...(fakeAudioOutput ? ["--disable-audio-output"] : []),
		],
		ignoreDefaultArgs: ["--mute-audio"],
	});
	try {
		const context = await browser.newContext({
			permissions: ["microphone", "camera"],
		});
		const page = await context.newPage();
		let sessionId: string | null = null;
		const clocksBefore: Awaited<ReturnType<typeof sampleClock>>[] = [];
		const clocksAfter: Awaited<ReturnType<typeof sampleClock>>[] = [];
		const scheduled: number[] = [];
		try {
			sessionId = await startSession(page, url);
			await page.waitForFunction(
				() => window.sincroBrowserProbe.ready(),
				undefined,
				{ timeout: 30_000 },
			);
			if (overlap) {
				const clock = await synchronizeClock(page);
				clocksBefore.push(clock, clock);
				await page.evaluate(
					({ clips: [first, second], trigger }) => {
						window.sincroBrowserProbe.armNext(second, trigger);
						window.sincroBrowserProbe.send(first);
					},
					{
						clips: clips.map((c) => c.pcm),
						trigger: overlapOnPhrase ? ("phrase" as const) : ("audio" as const),
					},
				);
				await page.waitForFunction(
					() =>
						window.sincroBrowserProbe.read().length === 2 &&
						window.sincroBrowserProbe.done(),
					undefined,
					{ timeout: 90_000 },
				);
			} else {
				for (const clip of clips) {
					clocksBefore.push(await synchronizeClock(page));
					scheduled.push(
						await page.evaluate(
							(pcm) => window.sincroBrowserProbe.send(pcm),
							clip.pcm,
						),
					);
					await page.waitForFunction(
						() => window.sincroBrowserProbe.done(),
						undefined,
						// 入力の再生時間を応答待ちの90秒へ算入しない。
						{ timeout: (clip.input.samples / SampleRate) * 1000 + 90_000 },
					);
					clocksAfter.push(await synchronizeClock(page));
				}
			}
		} finally {
			const finalClock = await synchronizeClock(page);
			if (overlap)
				for (let i = 0; i < clips.length; i++) clocksAfter[i] = finalClock;
			else if (scheduled.length > clocksAfter.length)
				clocksAfter.push(finalClock);
			// 途中で時間切れになっても、その時点までの結果を次の再生と区別して保存する。
			const observed = await page.evaluate(
				() => window.sincroBrowserProbe?.read() ?? [],
			);
			await output.writeFile(
				JSON.stringify(
					{
						version: 2,
						audio_output: fakeAudioOutput ? "fake" : "system",
						overlap_trigger: overlapOnPhrase ? "phrase" : "audio",
						mode: overlap ? "overlap" : "serial",
						clock_host_id: (
							await readFile("/proc/sys/kernel/random/boot_id", "utf8")
						).trim(),
						trial_id: randomUUID(),
						session_id: sessionId,
						clock: clocksBefore[0] ?? null,
						turns: clips.map((clip, index) => ({
							fixture: clip.fixture,
							clock_before: clocksBefore[index] ?? null,
							clock_after: clocksAfter[index] ?? null,
							input: {
								...clip.input,
								sample_rate: SampleRate,
								scheduled_browser_ms:
									observed[index]?.accepted_browser_ms ?? null,
							},
							...(observed[index] ?? {
								speech_id: null,
								user_wire: [],
								caption: [],
								assistant: [],
								first_phrase: null,
								first_telop: null,
								audio_start: null,
								response_end_browser_ms: null,
								unexpected_speech_id: null,
							}),
						})),
					},
					null,
					2,
				),
			);
		}
	} finally {
		await browser.close();
	}
}

try {
	await run();
} finally {
	await output.close();
}
