import { unavailableTalkModeReason } from "./rtcBoundarySchema";
import type { SincroRTCConfig, SincroRTCConfigManager } from "./sincroRtcConfigManager";

/** 置換接続の設定取得・利用可能モード確認を行う。世代の有効性は取得後に接続所有者が確認する。 */
export async function resolveRtcReplacementConfig(
    manager: Pick<SincroRTCConfigManager, "getConfig">,
    talkMode: string,
): Promise<{ config: SincroRTCConfig } | { reason: string }> {
    try {
        const config = await manager.getConfig();
        const reason = unavailableTalkModeReason(config.conversationModes, talkMode);
        return reason ? { reason } : { config };
    } catch {
        // 設定取得側が原因を記録する。画面には再試行方法を案内する。
        return { reason: "RTCの接続設定を取得できませんでした。接続を開始し直してください。" };
    }
}
