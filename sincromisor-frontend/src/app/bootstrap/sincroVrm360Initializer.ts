import { VRM360Scene } from "../../character/vrm360/vrm360Scene";
import { SincroVRMInitializer } from "./sincroVrmInitializer";

// VRM1.0 + 360動画背景ページの initializer。
// 基本フローは SincroVRMInitializer を再利用し、360 向け差分だけを override する。
export class SincroVRM360Initializer extends SincroVRMInitializer {
    protected override readonly settingsPage = "vrm360";
    // 基底の機器利用可否確認後、購読・OBS開始より前に適用するページ既定値。
    protected override readonly initialSettings = {
        enableCharacter: true,
        enableCharacterGaze: false,
        enableAutoMute: false,
    };

    /** XRとLooking Glassの開始導線を備えた WebGPURenderer (WebGL 2 固定) シーンを生成する。 */
    protected override createScene(signal?: AbortSignal): VRM360Scene {
        // 360 ページも VRM サムネイル生成/保存フローは base と同じ callback を使う。
        const vrmScene: VRM360Scene = new VRM360Scene({
            diagnostics: this.appController.debug.vrmDiagnostics,
            canvasRoot: this.charCanvas,
            characterControlLayer: this.characterControlLayer,
            vrmUrl: this.appController.dialog.getSelectedVrmUrl(),
            loadSignal: signal,
            retainVrmUrl: (url) => this.appController.dialog.retainVrmUrl(url),
            xrMode: true,
            preparePortrait: this.preparePortrait,
            rendererPage: "vrm360",
            onRendererLossStateChange: this.handleRendererLossStateChange,
        });
        // VRM1.0系から Looking Glass を起動する入口。Babylon legacy を経由しない。
        vrmScene.enableLookingGlassStartButton();
        return vrmScene;
    }
}
