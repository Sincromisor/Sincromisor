/** 絵文字の有無と無関係に、最後の読み上げ句・本文確定・静音をすべて待つ。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { installBrowserProbe } from "./browser_page_probe.ts";

function fixture() {
	let now = 1_000;
	let loud = true;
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
		window: {},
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
	probe.send([0, 0]);
	function receive(type, message) {
		const id = type === "user" ? "input" : "reply";
		nodes.set(`#sincroChatBox article[data-message-id="${id}"] p`, message);
		text.emit({ speech_id: 0, message_id: id, message_type: type, message });
		frame();
	}
	receive("user", "私の名前はミズホです。");
	return {
		probe,
		receive,
		telop(message) {
			telop.emit({ speech_id: 0, message });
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
