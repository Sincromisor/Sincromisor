import { unavailableTalkModeReason, usesAudioLipSync } from "./rtcBoundarySchema";
import type { SincroRTCConfig, SincroRTCConfigManager } from "./sincroRtcConfigManager";

/** 置換接続の設定取得・利用可能モード確認を行う。世代の有効性は取得後に接続所有者が確認する。 */
export async function checkReplacement(
    manager: Pick<SincroRTCConfigManager, "getConfig">,
    talkMode: string,
    previous: SincroRTCConfig,
): Promise<{ config: SincroRTCConfig } | { reason: string }> {
    try {
        const config = await manager.getConfig();
        const reason = unavailableTalkModeReason(config.conversationModes, talkMode);
        if (reason) return { reason };
        // 再生経路は利用者の開始操作時に準備するため、接続だけを置き換えることはできない。
        if (
            usesAudioLipSync(talkMode, previous.lipSyncSource) !==
            usesAudioLipSync(talkMode, config.lipSyncSource)
        ) {
            return {
                reason: "口の動きを音声に合わせる方法が変わりました。接続を開始し直してください。",
            };
        }
        return { config };
    } catch {
        // 設定取得側が原因を記録する。画面には再試行方法を案内する。
        return { reason: "RTCの接続設定を取得できませんでした。接続を開始し直してください。" };
    }
}
