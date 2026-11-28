/** 比較試験の間だけ疑似マイクを差し替え、画面・返却音・通信を同じ時計で観測する。 */

import type { TurnObservation, WireText } from "./browser_observation_types.ts";

type BrowserProbe = {
	ready(): boolean;
	send(samples: number[]): number;
	armNext(pcm: number[], trigger?: "audio" | "phrase"): void;
	done(): boolean;
	read(): TurnObservation[];
};

declare global {
	interface Window {
		sincroBrowserProbe: BrowserProbe;
	}
}

/** Playwrightから単独で注入する。音声処理の寿命は試験用ページと一致する。 */
export function installBrowserProbe(): void {
	// reason: 関数をそのままページへ注入するため、観測器の状態と補助関数を同一クロージャーに置く。
	const input = window.sincroInputProbe;
	const audio = input.audio;

	const turns: TurnObservation[] = [];
	const connectionStates: { browser_ms: number; state: string }[] = [];
	let nextInput: number[] | undefined;
	let nextTrigger: "audio" | "phrase" = "audio";
	let lastActivity = 0;
	let lastPlaybackSample = 0;
	const channels = new Map<string, RTCDataChannel>();
	const pending = new Map<string, { payload: WireText; received: number }>();
	let connection: RTCPeerConnection | undefined;
	let connectionChanged = false;
	let replayConnection: RTCPeerConnection | undefined;
	let observedAudio: HTMLAudioElement | undefined;
	const analyser = audio.createAnalyser();
	analyser.fftSize = 2048;
	const samples = new Float32Array(analyser.fftSize);
	const readTurn = () => turns.at(-1);

	/** 本文の受信直後にも呼び、描画待ちで短い合成処理を逃さない。 */
	function sendArmedInput(): void {
		const turn = readTurn();
		if (
			nextInput &&
			turn?.input_observation.ended &&
			(nextTrigger === "phrase" ? turn.last_readable_phrase : turn.audio_start)
		) {
			const pcm = nextInput;
			nextInput = undefined;
			window.sincroBrowserProbe.send(pcm);
		}
	}

	function receiveText(payload: WireText, received: number): void {
		const turn =
			turns.find((t) => t.speech_id === payload.speech_id) ?? readTurn();
		if (!turn || !Number.isSafeInteger(payload.speech_id)) return;
		if (payload.message_type === "user") {
			// 2つの入力を同じ発話として扱う状態では比較が成立しない。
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
				turn.last_response?.message_id === payload.message_id &&
				turn.last_response.message === payload.message
			) {
				// 現行の文章処理は末尾に同じ累積本文を送り、履歴を確定する。
				turn.response_end_browser_ms = received;
			} else {
				const phrase = payload.message.slice(
					turn.last_response?.message.length ?? 0,
				);
				// 絵文字・句読点だけの末尾は、読み上げ可能な句の完了を表さない。
				// 最後の読み上げ可能な句を保持し、本文の確定と再生後の静音は別に待つ。
				if (/[\p{L}\p{N}]/u.test(phrase))
					turn.last_readable_phrase = phrase.trim();
				turn.last_response = payload;
			}
		}
		lastActivity = received;
		pending.set(payload.message_id, { payload, received });
		if (nextTrigger === "phrase") sendArmedInput();
	}

	const nativeCreateDataChannel = RTCPeerConnection.prototype.createDataChannel;
	RTCPeerConnection.prototype.createDataChannel = function (label, options) {
		const channel = nativeCreateDataChannel.call(this, label, options);
		if (label !== "text_ch" && label !== "telop_ch") return channel;
		// 開始前の自動再接続も、最初のoffer・履歴・音声取得と別の会話になる。
		if (connection && connection !== this) connectionChanged = true;
		if (connection !== this)
			this.addEventListener("connectionstatechange", () => {
				connectionStates.push({
					browser_ms: performance.now(),
					state: this.connectionState,
				});
			});
		connection = this;
		input.attach(this);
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
			const turn = turns.find((t) => t.speech_id === payload.speech_id);
			if (!turn || !payload.message) return;
			turn.telop_wire.push({
				browser_ms: received,
				speech_id: payload.speech_id,
				text: payload.message,
				mora: {
					timestamp: payload.timestamp,
					vowel: payload.vowel,
					text: payload.text,
					length: payload.length,
					new_text: payload.new_text,
				},
			});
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
		for (const [id, { payload, received }] of pending) {
			const turn = turns.find((t) => t.speech_id === payload.speech_id);
			if (!turn) continue;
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
		const samplingGap = now - lastPlaybackSample;
		lastPlaybackSample = now;
		turn.playback.push({ browser_ms: now, peak });
		if (peak < 0.002) return;
		// 本文を合図に次入力を始めると、先行応答の音声が後から届く。
		// 次応答の本文・テロップがまだない間だけ先行応答へ帰属させる。
		// 混合後の波形は、どちらの第一声にも流用しない。
		const audibleTurn = !turn.overlapping
			? turn
			: turns.length === 2 && !turn.first_phrase && !turn.first_telop
				? turns[0]
				: undefined;
		if (audibleTurn?.first_phrase && audibleTurn.speech_id !== null)
			audibleTurn.audio_start ??= {
				browser_ms: now,
				peak,
				window_ms: (samples.length * 1000) / audio.sampleRate,
				sampling_gap_ms: samplingGap,
			};
		lastActivity = now;
	}

	function observeFrame(): void {
		const now = performance.now();
		paintText(now);
		samplePlayback(now);
		// 制御側の時計同期やIPCを挟むと短い応答が終わるため、同じフレームで次を送る。
		sendArmedInput();
		requestAnimationFrame(observeFrame);
	}

	const ready = () => {
		if (connectionChanged)
			throw new Error("RTC session changed before playback");
		return (
			input.ready() &&
			connection?.connectionState === "connected" &&
			channels.get("text_ch")?.readyState === "open" &&
			channels.get("telop_ch")?.readyState === "open" &&
			observedAudio !== undefined
		);
	};
	requestAnimationFrame(observeFrame);
	window.sincroBrowserProbe = {
		ready,
		send(pcm) {
			if (!ready()) throw new Error("RTC audio path is unavailable");
			if (replayConnection && replayConnection !== connection) {
				throw new Error("RTC session changed between the recorded turns");
			}
			replayConnection = connection;
			const overlapping = turns.length > 0 && !window.sincroBrowserProbe.done();
			const observation = input.send(pcm);
			turns.push({
				accepted_browser_ms: performance.now(),
				input_observation: observation,
				connection_states: connectionStates,
				overlapping,
				telop_wire: [],
				playback: [],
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
			lastActivity = performance.now();
			return lastActivity; // 受付時刻のみ。最後の有声音は音声スレッドの実測を使う。
		},
		done() {
			if (
				replayConnection !== connection ||
				connection?.connectionState !== "connected"
			) {
				throw new Error("RTC transport disconnected during playback");
			}
			if (turns.some((turn) => turn.unexpected_speech_id != null)) {
				throw new Error(
					"Audio playback overlapped an unexpected speech identifier",
				);
			}
			return Boolean(
				turns.length &&
					turns.every(
						(turn) =>
							turn.input_observation.ended &&
							!turn.input_observation.error &&
							turn.caption.length &&
							turn.assistant.length &&
							(turn.audio_start ||
								(turn.overlapping &&
									turn.first_telop &&
									turn.playback.some(
										(s) =>
											s.peak >= 0.002 &&
											s.browser_ms >=
												(turn.first_telop?.browser_ms ?? Infinity),
									))) &&
							turn.response_end_browser_ms !== null &&
							turn.last_readable_phrase &&
							turn.last_readable_telop === turn.last_readable_phrase &&
							performance.now() - lastActivity >= 2_000,
					),
			);
		},
		armNext: (pcm, trigger = "audio") => {
			nextInput = pcm;
			nextTrigger = trigger;
		},
		read: () => turns,
	};
}
