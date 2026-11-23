import { useSyncExternalStore } from "react";
import { rtcConfigManager } from "../../../rtc/sincroRtcConfigManager";

/** 起動前後の選択欄と開始操作が、同時点の配置情報を参照する。 */
export function useConversationModes() {
    return useSyncExternalStore(
        rtcConfigManager.subscribe,
        rtcConfigManager.getModes,
        rtcConfigManager.getModes,
    );
}
