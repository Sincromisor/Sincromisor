import { z } from "zod";

/** 翻訳の入出力言語の組み合わせ。 */
export const translateDirectionSchema = z.enum(["ja2en", "en2ja", "ja2ja", "en2en"]);
/** 声色見本の選択種別。 */
export const translateVoicePresetSchema = z.enum(["self", "female", "male", "custom"]);
/** 翻訳方向。 */
export type TranslateDirection = z.infer<typeof translateDirectionSchema>;
/** 声色選択。 */
export type TranslateVoicePreset = z.infer<typeof translateVoicePresetSchema>;
/** 初回Offerで指定する翻訳条件。 */
export type TranslateOfferSettings = {
    direction: TranslateDirection;
    voice_preset?: TranslateVoicePreset;
    voice_sample?: string;
};

/** WebSocket契約に由来する固定エラーコード。 */
export const translateErrorCodeSchema = z.enum([
    "invalid_request",
    "translator_busy",
    "engine_error",
    "protocol_error",
    "translator_unavailable",
    "session_timeout",
]);
/** 翻訳セッションの異常終了理由。 */
export type TranslateErrorCode = z.infer<typeof translateErrorCodeSchema>;
const status = z.literal("translate_status");
const statusSchema = z.discriminatedUnion("status", [
    z.object({ type: status, status: z.literal("ready") }),
    z.object({ type: status, status: z.literal("late"), late: z.boolean() }),
    z.object({ type: status, status: z.literal("done") }),
    z.object({ type: status, status: z.literal("error"), code: translateErrorCodeSchema }),
]);
const textSchema = z.object({
    type: z.literal("translate_text"),
    sequence: z.number().int().positive().safe(),
    text: z.string(),
});
const finishSchema = z.object({ type: z.literal("translate_finish") }).strict();
const eventSchema = z.union([statusSchema, textSchema, finishSchema]);

/** サーバーから届く翻訳状態。 */
export type TranslateStatusEvent = z.infer<typeof statusSchema>;
/** 翻訳専用チャネルの契約メッセージ。 */
export type TranslateEvent = z.infer<typeof eventSchema>;

/** 訳文や不正入力の詳細を例外に含めず、翻訳メッセージを検証する。 */
export function parseTranslateEvent(payload: string): TranslateEvent {
    try {
        if (new TextEncoder().encode(payload).length > 65536) throw new Error();
        return eventSchema.parse(JSON.parse(payload));
    } catch {
        // JSON解析例外にも入力本文が含まれ得るため固定文言に置き換える。
        throw new Error("Invalid translate payload.");
    }
}

/** 契約上有効な標準Base64の生PCMか確認する。 */
export function isVoiceSample(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 426668) return false;
    try {
        const decoded = atob(value);
        return (
            decoded.length >= 32000 &&
            decoded.length <= 320000 &&
            decoded.length % 2 === 0 &&
            btoa(decoded) === value
        );
    } catch {
        // 不正なBase64は形式違反として扱う。
        return false;
    }
}

const offerSettingsSchema = z
    .object({
        direction: translateDirectionSchema,
        voice_preset: translateVoicePresetSchema.optional(),
        voice_sample: z.string().optional(),
    })
    .strict();

/** 初回Offerの省略値を補い、声色と見本の整合性を検証する。 */
export function normalizeTranslateOffer(settings?: unknown): TranslateOfferSettings {
    const parsed = offerSettingsSchema.safeParse(
        settings === undefined ? { direction: "ja2en" } : settings,
    );
    if (!parsed.success) throw new Error("Invalid translate settings.");
    const input = parsed.data;
    const preset = input.voice_preset ?? (input.voice_sample === undefined ? "self" : "custom");
    if (preset === "self" && input.voice_sample === undefined) {
        return { direction: input.direction, voice_preset: preset };
    }
    if (preset !== "self" && isVoiceSample(input.voice_sample)) {
        return {
            direction: input.direction,
            voice_preset: preset,
            voice_sample: input.voice_sample,
        };
    }
    throw new Error("Invalid translate voice sample.");
}
