/** 非公開JSON原本の観測形式。nullは未観測を表し、0や前発話の値で補わない。 */
import type { InputObservation } from "./browser_input_probe.ts";

/** 同じ本文の確定再送も区別して保存する受信記録。 */
export type WireObservation = {
	browser_ms: number;
	message_id: string;
	text: string;
};

/** DOM描画を確認した本文。確定判定はサービス側の記録と照合する。 */
export type BrowserText = WireObservation & {
	received_browser_ms: number;
	final: null;
};

/** 既存text_ch契約から帰属に必要な項目を読む。 */
export type WireText = {
	message_id: string;
	message_type: string;
	speech_id: number;
	message: string;
};

/** 入力ごとの観測。混合再生ではaudio_startを欠測のまま保持する。 */
export type TurnObservation = {
	accepted_browser_ms: number;
	connection_states: { browser_ms: number; state: string }[];
	input_observation: InputObservation;
	overlapping: boolean;
	telop_wire: {
		browser_ms: number;
		speech_id: number;
		text: string;
		mora: {
			timestamp: number;
			vowel: string;
			text: string;
			length: number;
			new_text: boolean;
		};
	}[];
	playback: { browser_ms: number; peak: number }[];
	last_response?: WireText;
	speech_id: number | null;
	user_wire: WireObservation[];
	caption: BrowserText[];
	assistant: BrowserText[];
	first_phrase: { browser_ms: number; text: string } | null;
	first_telop: { browser_ms: number; text: string } | null;
	audio_start: {
		browser_ms: number;
		peak: number;
		window_ms: number;
		sampling_gap_ms: number;
	} | null;
	response_end_browser_ms: number | null;
	unexpected_speech_id: number | null;
	last_readable_phrase: string | null;
	last_telop_text: string | null;
	last_readable_telop: string | null;
};
