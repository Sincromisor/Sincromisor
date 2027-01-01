import { rtcConfigManager } from "../../features/rtc/sincroRtcConfigManager";
import type { SincroAppControllerRuntimeBundle } from "../bridges/sincroAppControllerRuntime";
import type { SincroAppSettingsSnapshot } from "../controller/sincroAppTypes";
import type { SincroAppSettingsPersistence } from "./sincroAppSettingsPersistence";

type PageSettings = Partial<SincroAppSettingsSnapshot>;

/** ページ既定値、保存値、URL指定の順で復元する。初期選択は利用者の編集として保存しない。 */
export function restorePageSettings(options: {
    runtime: SincroAppControllerRuntimeBundle;
    persistence: SincroAppSettingsPersistence;
    defaults: PageSettings;
    url: PageSettings;
    apply: (settings: PageSettings) => void;
}): () => void {
    const { runtime, persistence, defaults, url, apply } = options;
    const saved = persistence.load();
    apply({ ...defaults, ...saved, ...url });
    runtime.coreController.restoreAudioTuning(persistence);
    const debug = runtime.debugConsoleManager;
    const gaze = persistence.getGazeTuning();
    if (gaze !== undefined) debug.applyCharacterGazeTrackingTuning(gaze, "sync");
    const stopGaze = debug.subscribe((event) => {
        if (event.type === "gaze_tuning_edit") persistence.saveGazeTuning(event.config);
    });

    if (saved.talkMode !== undefined || url.talkMode !== undefined) return stopGaze;
    // 起動時に開始済みの設定取得を待つ。失敗後は再取得を許し、初回成功か手動選択で購読を終える。
    const stopEdit = runtime.settingsModel.subscribeSettingsEdit((edit) => {
        if (edit.talkMode !== undefined) stopSelection();
    });
    const stopModes = rtcConfigManager.subscribe(() => {
        const modes = rtcConfigManager.getModes();
        if (!Array.isArray(modes)) return;
        stopSelection();
        if (
            modes.length === 1 &&
            modes[0] === "sincro" &&
            runtime.settingsModel.getSetting("talkMode") === "chat"
        ) {
            apply({ talkMode: "sincro" });
        }
    });
    function stopSelection() {
        stopEdit();
        stopModes();
    }
    return () => {
        stopSelection();
        stopGaze();
    };
}
