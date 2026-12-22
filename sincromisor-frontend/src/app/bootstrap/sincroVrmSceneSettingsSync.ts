import { resolveConversationScene } from "../../character/scene/conversationScenes";
import type { VRMScene } from "../../character/scene/vrmScene";
import { subscribeWindowClock } from "../../character/scene/windowClock";
import { resolveWindowEnvironment } from "../../character/scene/windowEnvironment";
import type { SincroAppSettingsSnapshot } from "../controller";
import type { SincroSettingsPage } from "../settings/sincroAppSettingsPersistence";

/**
 * 通常・XRページの会話シーン設定と窓辺のリアルタイム時計購読を `VRMScene` へ同期する。
 * 時計購読の開始・解除をまとめ、`SincroVRMInitializer` 本体を起動とライフサイクル調停に集中させる。
 */
export function applySincroSceneRuntimeSettings(params: {
    scene: VRMScene;
    settings: SincroAppSettingsSnapshot;
    settingsPage: SincroSettingsPage;
    stopWindowClock?: () => void;
    onWindowClockTick: () => void;
}): (() => void) | undefined {
    const { scene, settings, settingsPage, onWindowClockTick } = params;
    let stopWindowClock = params.stopWindowClock;
    const art =
        settingsPage === "simple-vrm"
            ? resolveConversationScene(settings.sceneId).package?.manifest.art
            : undefined;
    const windowScene = art?.kind === "window";
    const live = windowScene && (settings.windowMonth === "live" || settings.windowHour === "live");
    // 時計の変化を照明へ反映する。手動設定・他シーン・アプリ解除時には購読を外す。
    if (live && !stopWindowClock) {
        stopWindowClock = subscribeWindowClock(onWindowClockTick);
    } else if (!live && stopWindowClock) {
        stopWindowClock();
        stopWindowClock = undefined;
    }
    scene.setConversationScene(
        settings.sceneId,
        windowScene ? resolveWindowEnvironment(settings, new Date(), art.timeline) : undefined,
    );
    scene.setRenderQualityMode(settings.vrmQualityMode);
    scene.setCharacterVisible(settings.enableCharacter);
    scene.setCharacterMotionTuning({
        motionScale: settings.characterMotionScale,
        eyeTrackingScale: settings.characterEyeTrackingScale,
    });
    return stopWindowClock;
}
