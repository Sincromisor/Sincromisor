import { z } from "zod";

const rtcSdpTypeSchema = z.enum(["answer", "offer", "pranswer"]);

const iceServerConfigSchema = z.object({
    urls: z.union([z.string(), z.array(z.string())]),
    username: z.string().optional(),
    credential: z.string().optional(),
});

const sincroRtcConfigSchema = z.object({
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

export type IceServerConfig = z.infer<typeof iceServerConfigSchema>;
/** 検証済みの設定応答。新規接続先・ICE設定と、設定画面で選択できる通常の会話モードを持つ。 */
export type SincroRTCConfig = z.infer<typeof sincroRtcConfigSchema>;
/** Offer Answerのwire表現。revision欠落はinitial接続のlegacy判定にだけ使用する。 */
export type OfferResponse = z.infer<typeof offerResponseSchema>;
export type IceCandidateResponse = z.infer<typeof iceCandidateResponseSchema>;
export type ChatMessage = z.infer<typeof chatMessagePayloadSchema>;
export type ChatHistory = {
    messages: ChatMessage[];
};
export type TelopChannelMessage = z.infer<typeof telopChannelPayloadSchema>;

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

/** telop_chのJSON文字列を口形同期segmentへ変換し、不正payloadをthrowする。 */
export function parseTelopChannelPayload(payload: string): TelopChannelMessage {
    return telopChannelPayloadSchema.parse(JSON.parse(payload));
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
    return modes.includes(mode) ? undefined : unavailableConversationModeReasons[mode];
}
