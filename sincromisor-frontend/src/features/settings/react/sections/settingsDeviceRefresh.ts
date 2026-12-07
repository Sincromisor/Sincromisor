import { useState } from "react";
import type { SincroMediaDeviceSnapshot } from "../../../media/devices/sincroMediaDeviceService";

/** 手動更新に失敗した場合だけ、操作した機器欄にエラーを通知する。 */
export function useSettingsDeviceRefresh(
    onRefreshDevices: () => Promise<SincroMediaDeviceSnapshot>,
): {
    refreshMessage: string;
    handleRefreshDevices: () => void;
} {
    const [refreshMessage, setRefreshMessage] = useState<string>("");
    return {
        refreshMessage,
        handleRefreshDevices: () => {
            setRefreshMessage("");
            void onRefreshDevices().then((nextSnapshot) => {
                if (nextSnapshot.refreshError) {
                    setRefreshMessage(`一覧の取得に失敗しました: ${nextSnapshot.refreshError}`);
                }
            });
        },
    };
}
