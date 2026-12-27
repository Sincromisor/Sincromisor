import type { RTCTalkClient } from "../../features/rtc/rtcTalkClient";
import type { TranslateOfferSettings } from "../../features/translate/translateTypes";
import { loadTranslateVoiceSample } from "../../features/translate/translateVoiceSampleStore";
import { loadPresetVoiceSample } from "../../features/translate/voiceSampleConverter";
import type { SincroAppSettingsSnapshot } from "./sincroAppTypes";

/** 初回Offer用の見本を取得する。未登録のカスタム音声では接続を抑止する。 */
export async function resolveTranslateSettings(
    settings: Pick<SincroAppSettingsSnapshot, "translateDirection" | "translateVoicePreset">,
): Promise<TranslateOfferSettings> {
    const preset = settings.translateVoicePreset;
    const result: TranslateOfferSettings = {
        direction: settings.translateDirection,
        voice_preset: preset,
    };
    if (preset === "self") return result;
    const sample =
        preset === "custom"
            ? await loadTranslateVoiceSample()
            : await loadPresetVoiceSample(preset);
    if (!sample) throw new Error("Custom voice sample is missing.");
    return { ...result, voice_sample: sample };
}

type TranslateClient = Pick<RTCTalkClient, "sendTranslateFinish" | "translateEventCallback">;

/** 終了操作を現在のRTCクライアントに限定し、停止時に排出待ちを取り消す。 */
export class TranslateSession {
    private timer?: ReturnType<typeof setTimeout>;
    private client?: TranslateClient;

    /** 接続の状態通知を監視し、末尾音声の再生を待って終了する。 */
    bind(client: TranslateClient, end: () => void): void {
        this.clear();
        this.client = client;
        client.translateEventCallback = (event) => {
            if (event.type === "translate_status" && event.status === "error") {
                this.clear();
            } else if (event.type === "translate_status" && event.status === "done") {
                clearTimeout(this.timer);
                this.timer = setTimeout(() => {
                    if (this.client === client) end();
                }, 200);
            }
        };
    }

    /** 現在の接続へ終了要求を送る。接続が失われた場合は画面に失敗を返す。 */
    finish(): void {
        if (!this.client) throw new Error("Translate session is unavailable.");
        this.client.sendTranslateFinish();
    }

    /** 停止・差し替え後に以前の完了通知で終了しないようにする。 */
    clear(): void {
        clearTimeout(this.timer);
        if (this.client) this.client.translateEventCallback = () => {};
        this.client = undefined;
    }
}

/** OBS自動開始を含め、未登録のカスタム見本では機器取得へ進ませない。 */
export async function assertCustomVoiceAvailable(
    settings: SincroAppSettingsSnapshot,
): Promise<void> {
    if (
        settings.talkMode === "translate" &&
        settings.translateVoicePreset === "custom" &&
        !(await loadTranslateVoiceSample())
    ) {
        throw new Error("Custom voice sample is missing.");
    }
}
