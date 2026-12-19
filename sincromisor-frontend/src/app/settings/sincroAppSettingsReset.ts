import {
    clearLocalScenePackages,
    stopLocalSceneSaving,
} from "../../character/scene/packages/localScenePackages";
import { DialogVrmFileService } from "../../features/dialog/model/dialogVrmFileService";
import {
    clearTranslateVoiceSample,
    stopTranslateVoiceSaving,
} from "../../features/translate/translateVoiceSampleStore";
import { frontendLogger } from "../../shared/logging/appLogger";
import { userStorageResetKey, withUserStorageLock } from "../../shared/storage/userStorageReset";
import {
    SincroAppSettingsPersistence,
    sincroSettingsPages,
    sincroSettingsStorageKey,
} from "./sincroAppSettingsPersistence";

/** 設定用URL指定だけを解除し、ページ・無関係なクエリー・ハッシュを保つ。 */
export function buildResetSettingsUrl(href: string): string {
    const url = new URL(href);
    url.searchParams.delete("talkMode");
    return url.href;
}

/**
 * 確認後に同一オリジンの所有データを削除して再読込する。取消は副作用を持たない。
 * 失敗時は保存停止を維持して再実行を許し、削除失敗をUIへ伝える。
 */
export async function resetSincroAppSettings(): Promise<void> {
    if (
        !window.confirm(
            "全ページの設定・デバッグ調整と、保存したVRM・サムネイル・個人背景・カスタム声色見本を削除します。元のローカルファイルは削除しません。再読み込みにより会話が終了し、全て初期設定に戻ります。実行しますか？",
        )
    )
        return;
    const url = buildResetSettingsUrl(window.location.href);
    // ロックの取得を待つ間や削除失敗後も、実行したタブからの保存を再開しない。
    SincroAppSettingsPersistence.stopSaving();
    DialogVrmFileService.stopSaving();
    stopLocalSceneSaving();
    stopTranslateVoiceSaving();
    try {
        if (!window.navigator?.locks) throw new Error("Web Locks are unavailable.");
        await withUserStorageLock(async () => {
            for (const page of sincroSettingsPages) {
                window.localStorage.removeItem(sincroSettingsStorageKey(page));
            }
            // 空き容量を確保してから世代を進め、他タブの保留中の操作を無効にする。
            window.localStorage.setItem(userStorageResetKey, crypto.randomUUID());
            await DialogVrmFileService.clearSavedSelection();
            await clearLocalScenePackages();
            await clearTranslateVoiceSample();
        });
    } catch (error) {
        frontendLogger.warn("Failed to reset saved settings, VRM and local scenes.", { error });
        throw error;
    }
    window.history.replaceState(window.history.state, "", url);
    window.location.reload();
}
