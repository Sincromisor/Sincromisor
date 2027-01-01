import { z } from "zod";

const rtcSdpTypeSchema = z.enum(["answer", "offer", "pranswer"]);

const iceServerConfigSchema = z.object({
    urls: z.union([z.string(), z.array(z.string())]),
    username: z.string().optional(),
    credential: z.string().optional(),
});

const sincroRtcConfigSchema = z.object({
    lipSyncSource: z.enum(["audio", "mora"]).optional(),
    authMode: z.enum(["disabled", "passkey"]),
    offerURL: z.string(),
    candidateURL: z.string(),
    iceServers: z.array(iceServerConfigSchema),
    conversationModes: z.array(z.enum(["chat", "sincro", "translate"])).min(1),
});

const offerResponseSchema = z.object({
    sdp: z.string(),
    type: rtcSdpTypeSchema,
    session_id: z.string(),
    offer_revision: z.number().int().positive().optional(),
});

const iceCandidateResponseSchema = z.object({
    status: z.boolean().optional(),
    reason: z.string().optional(),
});

const optionalExpressionCodeSchema = z.preprocess(
    (value) => (value === null ? undefined : value),
    z.number().optional(),
);

const chatMessagePayloadSchema = z.object({
    message_id: z.string(),
    message_type: z.string(),
    speaker_id: z.string(),
    speaker_name: z.string(),
    speech_id: z.number(),
    expression_code: optionalExpressionCodeSchema,
    message: z.string(),
    created_at: z.number(),
});

const telopChannelPayloadSchema = z.object({
    speech_id: z.number(),
    timestamp: z.number(),
    message: z.string(),
    vowel: z.string(),
    text: z.string(),
    length: z.number(),
    new_text: z.boolean(),
});

// 区間本文にはモーラの期限・母音がなく、発話内の先頭サンプル時刻で区別する。
const segmentPayloadSchema = z.strictObject({
    type: z.literal("segment"),
    speech_id: z.number().int().nonnegative(),
    timestamp: z.number().nonnegative(),
    message: z.string().min(1),
});
export type TelopPayload = TelopChannelMessage | z.infer<typeof segmentPayloadSchema>;

const speechCancelledPayloadSchema = z.object({
    type: z.literal("speech_cancelled"),
    speech_id: z.number().int().nonnegative(),
    reason: z.enum(["barge_in", "superseded", "client_cancel"]),
});

export type IceServerConfig = z.infer<typeof iceServerConfigSchema>;
/** 検証済みの設定応答。認証モード・新規接続先・ICE設定と、設定画面で選択できる通常の会話モードを持つ。 */
export type SincroRTCConfig = z.infer<typeof sincroRtcConfigSchema>;
/** シグナリング設定が通知する認証動作モード。 */
export type SincroAuthMode = SincroRTCConfig["authMode"];
/** Offer Answerのwire表現。revision欠落はinitial接続のlegacy判定にだけ使用する。 */
export type OfferResponse = z.infer<typeof offerResponseSchema>;
export type IceCandidateResponse = z.infer<typeof iceCandidateResponseSchema>;
export type ChatMessage = z.infer<typeof chatMessagePayloadSchema>;
export type ChatHistory = {
    messages: ChatMessage[];
};
export type TelopChannelMessage = z.infer<typeof telopChannelPayloadSchema>;
/** Barge-in等の発話取消に伴う口形・テロップ即時停止の制御通知。 */
export type SpeechCancelledMessage = z.infer<typeof speechCancelledPayloadSchema>;
/** text_ch（通常会話モード）で受信するメッセージの共用体。 */
export type TextChannelPayload =
    | { kind: "chat"; message: ChatMessage }
    | { kind: "speech_cancelled"; message: SpeechCancelledMessage };

/** 接続先・ICE設定・提供する会話モードを接続開始前に検証する。 */
export function parseSincroRTCConfig(value: unknown): SincroRTCConfig {
    return sincroRtcConfigSchema.parse(value);
}

/**
 * Offer Answerを検証する。
 * session/revisionと送信identityの一致確認はstate machineがoperation context付きで行う。
 */
export function parseOfferResponse(value: unknown): OfferResponse {
    return offerResponseSchema.parse(value);
}

/** Candidate応答の任意status/reason fieldを検証し、JSON形状不正時はthrowする。 */
export function parseIceCandidateResponse(value: unknown): IceCandidateResponse {
    return iceCandidateResponseSchema.parse(value);
}

/** text_chのJSON文字列をChatMessageへ変換し、不正payloadをthrowする。 */
export function parseChatMessagePayload(payload: string): ChatMessage {
    return chatMessagePayloadSchema.parse(JSON.parse(payload));
}

/**
 * 通常会話モードのtext_ch JSONをチャット本文または発話取消通知へ判別・検証する。
 * `type: "speech_cancelled"` を持つ制御通知と既存のChatMessageを厳格に区別する。
 */
export function parseTextChannelPayload(payload: string): TextChannelPayload {
    const parsed: unknown = JSON.parse(payload);
    if (
        typeof parsed === "object" &&
        parsed !== null &&
        "type" in parsed &&
        parsed.type === "speech_cancelled"
    ) {
        return { kind: "speech_cancelled", message: speechCancelledPayloadSchema.parse(parsed) };
    }
    return { kind: "chat", message: chatMessagePayloadSchema.parse(parsed) };
}

/** 区間通知をモーラとして誤って受理しないよう、種別のある通知は別に検証する。 */
export function parseTelopChannelPayload(payload: string): TelopPayload {
    const value: unknown = JSON.parse(payload);
    return value && typeof value === "object" && "type" in value
        ? segmentPayloadSchema.parse(value)
        : telopChannelPayloadSchema.parse(value);
}

/** 新規接続を拒否した会話モードを、設定画面の操作名で案内する。 */
export const unavailableConversationModeReasons = {
    translate: "この配置では「リアルタイム音声翻訳」を利用できません。",
    chat: "この配置では「キャラクターと話す」を利用できません。",
    sincro: "この配置では「キャラクターになる」を利用できません。「キャラクターと話す」を選んでください。",
} as const;

/** 新規接続または設定画面で、提供対象外の会話を選んだ場合だけ案内文を返す。診断モードは配置による制限を受けない。 */
export function unavailableTalkModeReason(
    modes: SincroRTCConfig["conversationModes"],
    mode: string,
): string | undefined {
    if (mode !== "chat" && mode !== "sincro" && mode !== "translate") return undefined;
    if (mode === "chat" && !modes.includes(mode) && modes.includes("sincro")) {
        return "この構成では「キャラクターと話す」は利用できません。「キャラクターになる」を選んでください。";
    }
    return modes.includes(mode) ? undefined : unavailableConversationModeReasons[mode];
}

/** 旧サーバーの通常会話はモーラ同期。翻訳は配備によらず受信音声を使う。 */
export function usesAudioLipSync(mode: string, source: SincroRTCConfig["lipSyncSource"]): boolean {
    return mode === "translate" || ((mode === "chat" || mode === "sincro") && source === "audio");
}
