/** 試験PCMを音声スレッドで順番に送出し、予定でなく処理済み標本位置を報告する。 */
class TrialMicrophone extends AudioWorkletProcessor {
	constructor() {
		super();
		this.clip = null;
		this.port.onmessage = ({ data }) => {
			if (this.clip) {
				this.port.postMessage({ id: data.id, error: "input_overlap" });
				return;
			}
			this.clip = { ...data, offset: 0, first: null, last: null, voiced: 0 };
		};
	}

	process(_inputs, outputs) {
		const output = outputs[0][0];
		const clip = this.clip;
		if (!clip) return true;
		const start = clip.offset;
		for (let i = 0; i < output.length && clip.offset < clip.pcm.length; i++) {
			const value = clip.pcm[clip.offset++];
			output[i] = value / 32768;
			if (Math.abs(value) >= 128) {
				clip.first ??= currentFrame + i;
				clip.last = currentFrame + i;
				clip.voiced++;
			}
		}
		const ended = clip.offset === clip.pcm.length;
		// 約100 msごとと末尾を通知し、長い入力の途中停止と完送を区別する。
		if (ended || Math.floor(start / 1600) !== Math.floor(clip.offset / 1600)) {
			this.port.postMessage({
				id: clip.id,
				processed_samples: clip.offset,
				first_voiced_audio_ms:
					clip.first === null ? null : (clip.first * 1000) / sampleRate,
				last_voiced_audio_ms:
					clip.last === null ? null : (clip.last * 1000) / sampleRate,
				voiced_samples: clip.voiced,
				ended,
			});
		}
		if (ended) this.clip = null;
		return true;
	}
}
registerProcessor("trial-microphone", TrialMicrophone);
