/** 音声スレッドの送出標本・音声時計・WebRTC送信統計を同じ試験入力へ結び付ける。 */
export type InputObservation = {
	receive: {
		browser_ms: number;
		id: string;
		packets: number;
		lost: number;
		concealed: number;
		samples: number;
		jitter_delay: number;
		jitter_count: number;
	}[];
	processed_samples: number;
	voiced_samples: number;
	first_voiced_audio_ms: number | null;
	last_voiced_audio_ms: number | null;
	ended: boolean;
	error: string | null;
	progress: { browser_ms: number; processed_samples: number }[];
	clocks: {
		browser_ms: number;
		audio_ms: number;
		width_ms: number;
		state: string;
	}[];
	transport: {
		browser_ms: number;
		id: string;
		packets: number;
		bytes: number;
		energy: number | null;
		duration: number | null;
	}[];
};

declare global {
	interface Window {
		sincroInputProbe: {
			audio: AudioContext;
			ready(): boolean;
			attach(connection: RTCPeerConnection): void;
			send(pcm: number[]): InputObservation;
		};
	}
}

/** 単独でページへ注入する。音声グラフと監視タイマーはページ終了時に破棄される。 */
export function installInputProbe(options: {
	sampleRate: number;
	worklet: string;
}): void {
	// reason: ページへの関数注入で外部変数を参照できないため、音声グラフと監視関数の所有者をまとめる。
	const audio = new AudioContext({ sampleRate: options.sampleRate });
	const microphone = audio.createMediaStreamDestination();
	let generator: AudioWorkletNode | undefined;
	let connection: RTCPeerConnection | undefined;
	const records: InputObservation[] = [];
	let polling = false;

	function sampleClock(): void {
		const before = performance.now();
		const audioMs = audio.currentTime * 1000;
		const after = performance.now();
		for (const record of records) {
			// 完送後も短い余白を採り、最後の有声音を前後の時計で挟む。
			if (
				record.ended &&
				after - (record.progress.at(-1)?.browser_ms ?? 0) > 1000
			)
				continue;
			record.clocks.push({
				browser_ms: (before + after) / 2,
				audio_ms: audioMs,
				width_ms: after - before,
				state: audio.state,
			});
		}
	}

	async function sampleTransport(): Promise<void> {
		if (!connection || polling) return;
		polling = true;
		try {
			const stats = await connection.getStats();
			const now = performance.now();
			stats.forEach((row) => {
				if (row.type === "inbound-rtp" && row.kind === "audio") {
					for (const record of records)
						record.receive.push({
							browser_ms: now,
							id: row.id,
							packets: row.packetsReceived,
							lost: row.packetsLost,
							concealed: row.concealedSamples,
							samples: row.totalSamplesReceived,
							jitter_delay: row.jitterBufferDelay,
							jitter_count: row.jitterBufferEmittedCount,
						});
				}
				if (row.type !== "outbound-rtp" || row.kind !== "audio") return;
				const source = stats.get(row.mediaSourceId);
				for (const record of records) {
					if (
						record.ended &&
						now - (record.progress.at(-1)?.browser_ms ?? 0) > 1000
					)
						continue;
					record.transport.push({
						browser_ms: now,
						id: row.id,
						packets: row.packetsSent,
						bytes: row.bytesSent,
						energy: source?.totalAudioEnergy ?? null,
						duration: source?.totalSamplesDuration ?? null,
					});
				}
			});
		} catch (error) {
			for (const record of records)
				if (!record.ended) record.error = `stats: ${String(error)}`;
		} finally {
			polling = false;
		}
	}

	// MediaStreamDestinationだけのグラフが止まる場合を避け、無音の出力先も維持する。
	// 実音声をスピーカーへ混ぜないため、ゲイン0は接続前に設定する。
	const sink = audio.createGain();
	sink.gain.value = 0;
	sink.connect(audio.destination);
	const moduleUrl = URL.createObjectURL(
		new Blob([options.worklet], { type: "text/javascript" }),
	);
	void audio.audioWorklet
		.addModule(moduleUrl)
		.then(() => {
			generator = new AudioWorkletNode(audio, "trial-microphone", {
				numberOfInputs: 0,
				outputChannelCount: [1],
			});
			generator.connect(microphone);
			generator.connect(sink);
			generator.port.onmessage = ({ data }) => {
				const record = records[data.id];
				if (!record) return;
				if (data.error) {
					record.error = data.error;
					return;
				}
				Object.assign(record, {
					processed_samples: data.processed_samples,
					voiced_samples: data.voiced_samples,
					first_voiced_audio_ms: data.first_voiced_audio_ms,
					last_voiced_audio_ms: data.last_voiced_audio_ms,
					ended: data.ended,
				});
				record.progress.push({
					browser_ms: performance.now(),
					processed_samples: data.processed_samples,
				});
				sampleClock();
			};
		})
		.finally(() => URL.revokeObjectURL(moduleUrl));
	const native = navigator.mediaDevices.getUserMedia.bind(
		navigator.mediaDevices,
	);
	navigator.mediaDevices.getUserMedia = async (constraints) => {
		const stream = await native(constraints);
		for (const track of stream.getAudioTracks()) {
			stream.removeTrack(track);
			track.stop();
			stream.addTrack(microphone.stream.getAudioTracks()[0].clone());
		}
		return stream;
	};
	document.addEventListener("click", () => void audio.resume(), {
		once: true,
		capture: true,
	});
	setInterval(() => {
		sampleClock();
		void sampleTransport();
	}, 100);
	window.sincroInputProbe = {
		audio,
		ready: () =>
			Boolean(
				generator &&
					audio.state === "running" &&
					audio.sampleRate === options.sampleRate,
			),
		attach: (peer) => {
			connection = peer;
		},
		send(pcm) {
			if (
				!generator ||
				audio.state !== "running" ||
				records.some((r) => !r.ended)
			)
				throw new Error("Synthetic input is unavailable or busy");
			const record: InputObservation = {
				receive: [],
				processed_samples: 0,
				voiced_samples: 0,
				first_voiced_audio_ms: null,
				last_voiced_audio_ms: null,
				ended: false,
				error: null,
				progress: [],
				clocks: [],
				transport: [],
			};
			records.push(record);
			sampleClock();
			void sampleTransport();
			generator.port.postMessage({ id: records.length - 1, pcm });
			return record;
		},
	};
}
