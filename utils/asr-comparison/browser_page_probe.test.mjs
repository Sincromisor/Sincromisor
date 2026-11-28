/** 絵文字の有無と無関係に、最後の読み上げ句・本文確定・静音をすべて待つ。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { installBrowserProbe } from "./browser_page_probe.ts";

function fixture(initiallyLoud = true, sendImmediately = true) {
	let now = 1_000;
	let loud = initiallyLoud;
	let frame;
	const nodes = new Map();
	const listeners = new Map();
	class Stream {
		getAudioTracks() {
			return [{}];
		}
	}
	class AudioElement {
		id = "rtcAudio";
		paused = false;
		muted = false;
		volume = 1;
		captureStream() {
			return new Stream();
		}
	}
	class Audio {
		state = "running";
		sampleRate = 48_000;
		currentTime = 0;
		createMediaStreamDestination() {
			return { stream: new Stream() };
		}
		createConstantSource() {
			return { offset: { value: 1 }, connect() {}, start() {} };
		}
		createAnalyser() {
			return {
				fftSize: 2048,
				getFloatTimeDomainData(values) {
					values.fill(loud ? 0.1 : 0);
				},
			};
		}
		createMediaStreamSource() {
			return { connect() {} };
		}
		createBuffer() {
			return { getChannelData: () => new Float32Array(2) };
		}
		createBufferSource() {
			return {
				connect() {},
				disconnect() {},
				addEventListener() {},
				start() {},
			};
		}
	}
	class Peer {
		addEventListener() {}
		connectionState = "connected";
		createDataChannel() {
			let listener;
			return {
				readyState: "open",
				addEventListener(_event, fn) {
					listener = fn;
				},
				emit(body) {
					listener({ data: JSON.stringify(body) });
				},
			};
		}
	}
	const context = createContext({
		window: {
			sincroInputProbe: {
				audio: new Audio(),
				ready: () => true,
				attach() {},
				send: () => ({ ended: true, error: null }),
			},
		},
		AudioContext: Audio,
		HTMLAudioElement: AudioElement,
		MediaStream: Stream,
		RTCPeerConnection: Peer,
		CSS: { escape: (id) => id },
		navigator: { mediaDevices: { getUserMedia() {} } },
		performance: { now: () => now },
		document: {
			addEventListener(name, listener) {
				listeners.set(name, listener);
			},
			querySelector(selector) {
				return {
					checkVisibility: () => true,
					textContent: nodes.get(selector),
				};
			},
		},
		requestAnimationFrame(fn) {
			frame = fn;
		},
	});
	// 実ブラウザーのaddInitScriptと同様、関数を単独で直列化して注入する。
	runInContext(`(${installBrowserProbe.toString()})(16000)`, context);
	const peer = new Peer();
	const text = peer.createDataChannel("text_ch");
	const telop = peer.createDataChannel("telop_ch");
	listeners.get("playing")({ target: new AudioElement() });
	const probe = context.window.sincroBrowserProbe;
	if (sendImmediately) probe.send([0, 0]);
	function receive(type, message, speechId = 0) {
		const id = type === "user" ? "input" : "reply";
		nodes.set(`#sincroChatBox article[data-message-id="${id}"] p`, message);
		text.emit({
			speech_id: speechId,
			message_id: id,
			message_type: type,
			message,
		});
		frame();
	}
	receive("user", "私の名前はミズホです。");
	return {
		probe,
		receive,
		telop(message, speechId = 0) {
			telop.emit({ speech_id: speechId, message });
		},
		loud() {
			loud = true;
			frame();
		},
		reconnect() {
			const peer = new Peer();
			peer.createDataChannel("text_ch");
			peer.createDataChannel("telop_ch");
		},
		quiet() {
			loud = false;
			now += 2_001;
			frame();
		},
	};
}

test("末尾の絵文字のテロップが届いても、最後の読み上げ句で完了する", () => {
	const f = fixture();
	f.receive("assistant", "こんにちは。");
	f.telop("こんにちは。");
	f.receive("assistant", "こんにちは。 😊");
	f.receive("assistant", "こんにちは。 😊");
	f.telop("😊");
	assert.equal(f.probe.done(), false);
	f.quiet();
	assert.equal(f.probe.done(), true);
});

test("最後の読み上げ句の未到着や本文の未確定を静音で成功にしない", () => {
	const f = fixture();
	f.receive("assistant", "こんにちは。");
	f.telop("こんにちは。");
	f.receive("assistant", "こんにちは。 ミズホさん！");
	f.quiet();
	assert.equal(f.probe.done(), false);
	f.receive("assistant", "こんにちは。 ミズホさん！");
	f.quiet();
	assert.equal(f.probe.done(), false);
	f.telop("ミズホさん！");
	f.quiet();
	assert.equal(f.probe.done(), true);
});

test("重複中の古いテロップを元発話へ戻し、既存音を次の第一声へ流用しない", () => {
	const f = fixture();
	f.receive("assistant", "最初の返答。");
	assert.ok(f.probe.read()[0].audio_start);
	f.probe.send([0, 0]);
	f.receive("user", "次の質問", 1);
	f.telop("最初の返答。", 0);
	f.receive("assistant", "次の返答。", 1);
	assert.equal(f.probe.read()[0].last_telop_text, "最初の返答。");
	assert.equal(f.probe.read()[1].unexpected_speech_id, null);
	assert.equal(f.probe.read()[1].audio_start, null);
	assert.equal(f.probe.read()[1].overlapping, true);
});

test("重複入力は第一声を観測したフレーム内で開始する", () => {
	const f = fixture();
	f.probe.armNext([0, 0]);
	f.receive("assistant", "最初の返答。");
	assert.equal(f.probe.read().length, 2);
	assert.equal(
		f.probe.read()[1].accepted_browser_ms,
		f.probe.read()[0].audio_start.browser_ms,
	);
	assert.equal(f.probe.read()[1].audio_start, null);
});

test("本文で次入力を始めても、次応答前の第一声は先行応答へ記録する", () => {
	const f = fixture(false);
	f.probe.armNext([0, 0], "phrase");
	f.receive("assistant", "先行の返答。");
	assert.equal(f.probe.read().length, 2);
	assert.equal(f.probe.read()[0].audio_start, null);
	f.loud();
	assert.ok(f.probe.read()[0].audio_start);
	assert.equal(f.probe.read()[1].audio_start, null);
});

test("次応答が始まった後の混合音を先行応答の第一声にしない", () => {
	const f = fixture(false);
	f.probe.armNext([0, 0], "phrase");
	f.receive("assistant", "先行の返答。");
	f.receive("user", "次の質問", 1);
	f.receive("assistant", "次の返答。", 1);
	f.loud();
	assert.equal(f.probe.read()[0].audio_start, null);
	assert.equal(f.probe.read()[1].audio_start, null);
});

test("本文を合図にする場合も句読点だけでは次入力を始めない", () => {
	const f = fixture(false);
	f.probe.armNext([0, 0], "phrase");
	f.receive("assistant", "…😊");
	assert.equal(f.probe.read().length, 1);
	f.receive("assistant", "…😊こんにちは。");
	assert.equal(f.probe.read().length, 2);
});

test("最初の入力より前の再接続も最初のofferとは別の試行として拒否する", () => {
	const f = fixture(false, false);
	assert.ok(f.probe.ready());
	f.reconnect();
	assert.throws(() => f.probe.ready(), /RTC session changed/);
	assert.throws(() => f.probe.send([0, 0]), /RTC session changed/);
	assert.equal(f.probe.read().length, 0);
});
