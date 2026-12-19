import {
    type SincroRTCConfig,
    unavailableTalkModeReason,
} from "../../features/rtc/rtcBoundarySchema";
import type { TranslateOfferSettings } from "../../features/translate/translateTypes";
import type { SincroAppSettingsSnapshot } from "./sincroAppTypes";
import { resolveTranslateSettings } from "./translateSession";

/** 接続生成前の失敗理由を利用者向けの固定文言で保持する。 */
export class RtcPreparationError extends Error {
    constructor(
        readonly reason: string,
        readonly cause?: unknown,
    ) {
        super("RTC connection preparation failed.");
    }
}

/** 配置の取得結果と声色見本を検証してからRTCに渡す。 */
export async function prepareRtcConnection(
    getConfig: () => Promise<SincroRTCConfig>,
    talkMode: string,
    settings: Pick<SincroAppSettingsSnapshot, "translateDirection" | "translateVoicePreset">,
): Promise<{ config: SincroRTCConfig; translate?: TranslateOfferSettings }> {
    let config: SincroRTCConfig;
    try {
        config = await getConfig();
    } catch (error) {
        throw new RtcPreparationError(
            "RTCの接続設定を取得できませんでした。接続を開始し直してください。",
            error,
        );
    }
    const reason = unavailableTalkModeReason(config.conversationModes, talkMode);
    if (reason) throw new RtcPreparationError(reason);
    if (talkMode !== "translate") return { config };
    try {
        return { config, translate: await resolveTranslateSettings(settings) };
    } catch (error) {
        throw new RtcPreparationError(
            "声色見本を読み込めませんでした。設定を確認してください。",
            error,
        );
    }
}
