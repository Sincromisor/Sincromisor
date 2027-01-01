import type {
    ChatMessage,
    SpeechCancelledMessage,
    TelopChannelMessage,
    TelopPayload,
} from "../../rtc/rtcMessage";

export type CurrentMora = {
    moraID: number;
    mora: TelopChannelMessage;
    msec: number;
    endTime: number;
};

export type TalkManagerEvent =
    | { type: "session_started"; generation: number }
    | { type: "text_channel_message"; message: ChatMessage }
    | { type: "telop_channel_message"; message: TelopPayload }
    | {
          type: "speech_cancelled";
          speechId: number;
          reason: SpeechCancelledMessage["reason"];
      };

/** 発話IDは接続内だけで一意なので、画面内の接続世代と組にして保持する。 */
export type TelopTextSegment = {
    sessionGeneration: number;
    speechId: number;
    text: string;
};
