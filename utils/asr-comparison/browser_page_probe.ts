/** 比較試験の間だけ疑似マイクを差し替え、画面・返却音・通信を同じ時計で観測する。 */

type WireObservation = {
	browser_ms: number;
	message_id: string;
	text: string;
};

type BrowserText = WireObservation & {
	received_browser_ms: number;
	final: null;
};

type WireText = {
	message_id: string;
	message_type: string;
	speech_id: number;
	message: string;
};

type TurnObservation = {
	speech_id: number | null;
	user_wire: WireObservation[];
	caption: BrowserText[];
	assistant: BrowserText[];
	first_phrase: { browser_ms: number; text: string } | null;
	first_telop: { browser_ms: number; text: string } | null;
	audio_start: { browser_ms: number; peak: number; window_ms: number } | null;
	response_end_browser_ms: number | null;
	unexpected_speech_id: number | null;
	last_readable_phrase: string | null;
	last_telop_text: string | null;
	last_readable_telop: string | null;
};

type BrowserProbe = {
	ready(): boolean;
	send(samples: number[]): number;
	done(): boolean;
	read(): TurnObservation[];
};

declare global {
	interface Window {
		sincroBrowserProbe: BrowserProbe;
	}
}

/** Playwrightから単独で注入する。音声処理の寿命は試験用ページと一致する。 */
export function installBrowserProbe(sampleRate: number): void {
	const audio = new AudioContext();
	const microphone = audio.createMediaStreamDestination();
	// 素材の間も実マイクと同様に無音を供給する。ページの終了時に音声グラフごと破棄する。
	const silence = audio.createConstantSource();
	silence.offset.value = 0;
	silence.connect(microphone);
	silence.start();
	const probeInput = microphone.stream.getAudioTracks()[0];
	if (!probeInput) throw new Error("Missing synthetic microphone");

	// 専用ブラウザーの疑似デバイスから映像と許可処理を得て、音声だけを入力素材へ置き換える。
	const nativeGetUserMedia = navigator.mediaDevices.getUserMedia.bind(
		navigator.mediaDevices,
	);
	navigator.mediaDevices.getUserMedia = async (constraints) => {
		const stream = await nativeGetUserMedia(constraints);
		for (const track of stream.getAudioTracks()) {
			stream.removeTrack(track);
			track.stop();
			stream.addTrack(probeInput.clone());
		}
		return stream;
	};

	const turns: TurnObservation[] = [];
	let lastActivity = 0;
	let lastResponse: WireText | undefined;
	const channels = new Map<string, RTCDataChannel>();
	const pending = new Map<string, { payload: WireText; received: number }>();
	let connection: RTCPeerConnection | undefined;
	let replayConnection: RTCPeerConnection | undefined;
	let observedAudio: HTMLAudioElement | undefined;
	const analyser = audio.createAnalyser();
	analyser.fftSize = 2048;
	const samples = new Float32Array(analyser.fftSize);
	const readTurn = () => turns.at(-1);

	function receiveText(payload: WireText, received: number): void {
		const turn = readTurn();
		if (!turn || !Number.isSafeInteger(payload.speech_id)) return;
		if (payload.message_type === "user") {
			// 2つの入力を同じ発話として扱う状態では比較が成立しない。
			if (turns.slice(0, -1).some((old) => old.speech_id === payload.speech_id))
				return;
			turn.speech_id ??= payload.speech_id;
			if (turn.speech_id !== payload.speech_id)
				turn.unexpected_speech_id = payload.speech_id;
		}
		if (turn.speech_id !== payload.speech_id) return;
		if (payload.message_type === "user") {
			// 同じ本文の確定再送も、描画とは別に受信時刻を残して照合する。
			turn.user_wire.push({
				browser_ms: received,
				message_id: payload.message_id,
				text: payload.message,
			});
		}
		if (!payload.message.trim()) return;
		if (payload.message_type !== "user" && payload.message_type !== "error") {
			// 現行の文章処理は読み上げ可能な句を最初の空でない本文として送る。
			turn.first_phrase ??= { browser_ms: received, text: payload.message };
			if (
				lastResponse?.message_id === payload.message_id &&
				lastResponse.message === payload.message
			) {
				// 現行の文章処理は末尾に同じ累積本文を送り、履歴を確定する。
				turn.response_end_browser_ms = received;
			} else {
				const phrase = payload.message.slice(lastResponse?.message.length ?? 0);
				// 絵文字・句読点だけの末尾は、読み上げ可能な句の完了を表さない。
				// 最後の読み上げ可能な句を保持し、本文の確定と再生後の静音は別に待つ。
				if (/[\p{L}\p{N}]/u.test(phrase))
					turn.last_readable_phrase = phrase.trim();
				lastResponse = payload;
			}
		}
		lastActivity = received;
		pending.set(payload.message_id, { payload, received });
	}

	const nativeCreateDataChannel = RTCPeerConnection.prototype.createDataChannel;
	RTCPeerConnection.prototype.createDataChannel = function (label, options) {
		const channel = nativeCreateDataChannel.call(this, label, options);
		if (label !== "text_ch" && label !== "telop_ch") return channel;
		connection = this;
		channels.set(label, channel);
		channel.addEventListener("message", ({ data }) => {
			if (connection !== this || channels.get(label) !== channel) return;
			const received = performance.now();
			if (typeof data !== "string") return;
			const payload = JSON.parse(data);
			if (label === "text_ch") {
				receiveText(payload, received);
				return;
			}
			const turn = readTurn();
			if (!turn || !payload.message) return;
			if (
				turns.slice(0, -1).some((old) => old.speech_id === payload.speech_id)
			) {
				turn.unexpected_speech_id = payload.speech_id;
			}
			if (turn.speech_id === payload.speech_id) {
				turn.first_telop ??= { browser_ms: received, text: payload.message };
				turn.last_telop_text = payload.message.trim();
				if (/[\p{L}\p{N}]/u.test(payload.message))
					turn.last_readable_telop = payload.message.trim();
				lastActivity = received;
			}
		});
		return channel;
	};

	function paintText(now: number): void {
		const turn = readTurn();
		if (!turn) return;
		for (const [id, { payload, received }] of pending) {
			const body = document.querySelector<HTMLElement>(
				`#sincroChatBox article[data-message-id="${CSS.escape(id)}"] p`,
			);
			if (
				!body?.checkVisibility({
					opacityProperty: true,
					visibilityProperty: true,
				})
			)
				continue;
			if (body.textContent !== payload.message) continue;
			const list =
				payload.message_type === "user" ? turn.caption : turn.assistant;
			if (list.at(-1)?.text !== payload.message) {
				list.push({
					browser_ms: now,
					received_browser_ms: received,
					message_id: id,
					text: payload.message,
					// text_chに確定フラグは無い。後段でサービスの確定記録と照合する。
					final: null,
				});
			}
			pending.delete(id);
		}
	}

	document.addEventListener(
		"playing",
		(event) => {
			const element = event.target;
			if (
				!(element instanceof HTMLAudioElement) ||
				element.id !== "rtcAudio" ||
				observedAudio
			)
				return;
			// Chromeで実際に再生を始めた要素のストリームだけを採取する。
			if (
				!("captureStream" in element) ||
				typeof element.captureStream !== "function"
			) {
				throw new Error("Chrome audio capture is unavailable");
			}
			const capture: unknown = element.captureStream();
			if (!(capture instanceof MediaStream))
				throw new Error("Expected playback capture stream");
			for (const track of capture.getAudioTracks()) {
				const source = audio.createMediaStreamSource(new MediaStream([track]));
				source.connect(analyser);
				observedAudio = element;
			}
		},
		true,
	);

	function samplePlayback(now: number): void {
		const turn = readTurn();
		if (
			!turn ||
			!observedAudio ||
			observedAudio.paused ||
			observedAudio.muted ||
			observedAudio.volume === 0
		)
			return;
		analyser.getFloatTimeDomainData(samples);
		let peak = 0;
		for (const value of samples) peak = Math.max(peak, Math.abs(value));
		if (peak < 0.002) return;
		turn.audio_start ??= {
			browser_ms: now,
			peak,
			window_ms: (samples.length * 1000) / audio.sampleRate,
		};
		lastActivity = now;
	}

	function observeFrame(): void {
		const now = performance.now();
		paintText(now);
		samplePlayback(now);
		requestAnimationFrame(observeFrame);
	}

	const ready = () =>
		audio.state === "running" &&
		connection?.connectionState === "connected" &&
		channels.get("text_ch")?.readyState === "open" &&
		channels.get("telop_ch")?.readyState === "open" &&
		observedAudio !== undefined;
	document.addEventListener("click", () => void audio.resume(), {
		once: true,
		capture: true,
	});
	requestAnimationFrame(observeFrame);
	window.sincroBrowserProbe = {
		ready,
		send(pcm) {
			if (!ready()) throw new Error("RTC audio path is unavailable");
			if (replayConnection && replayConnection !== connection) {
				throw new Error("RTC session changed between the recorded turns");
			}
			replayConnection = connection;
			pending.clear();
			lastResponse = undefined;
			turns.push({
				speech_id: null,
				user_wire: [],
				caption: [],
				assistant: [],
				first_phrase: null,
				first_telop: null,
				audio_start: null,
				response_end_browser_ms: null,
				unexpected_speech_id: null,
				last_readable_phrase: null,
				last_telop_text: null,
				last_readable_telop: null,
			});
			const buffer = audio.createBuffer(1, pcm.length, sampleRate);
			const float = buffer.getChannelData(0);
			for (let index = 0; index < pcm.length; index++)
				float[index] = pcm[index] / 32768;
			const source = audio.createBufferSource();
			source.buffer = buffer;
			source.connect(microphone);
			source.addEventListener("ended", () => source.disconnect(), {
				once: true,
			});
			const before = performance.now();
			const audioNow = audio.currentTime;
			const after = performance.now();
			const scheduled = audioNow + 0.1;
			// 疑似マイクはスピーカーを通らない。グラフの現在時刻を直接ページ時計で挟む。
			lastActivity = after;
			source.start(scheduled);
			return (before + after) / 2 + (scheduled - audioNow) * 1000;
		},
		done() {
			const turn = readTurn();
			if (replayConnection !== connection) {
				throw new Error("RTC session changed during playback");
			}
			if (turn?.unexpected_speech_id != null) {
				throw new Error(
					"Audio playback overlapped an unexpected speech identifier",
				);
			}
			return Boolean(
				turn?.caption.length &&
					turn.assistant.length &&
					turn.audio_start &&
					turn.response_end_browser_ms !== null &&
					turn.last_readable_phrase &&
					turn.last_readable_telop === turn.last_readable_phrase &&
					performance.now() - lastActivity >= 2_000,
			);
		},
		read: () => turns,
	};
}
