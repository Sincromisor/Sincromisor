/**
 * `VRMScene` の基本シーングラフ（Scene・光源・床グリッド・室内効果・品質制御・カメラ・VRM 管理）を組み立てる。
 */
import { GridHelper, Scene } from "three";
import { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import { VRMCamera } from "./vrmCamera";
import { VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import { VRMLight } from "./vrmLight";
import type { VrmRenderMetricsCollector } from "./vrmRenderMetrics";
import {
    createVrmSceneQualityCoordinator,
    type VrmSceneQualityCoordinator,
} from "./vrmSceneQualityCoordinator";
import type { VRMSceneOptions } from "./vrmSceneRendererLifecycle";

/** `createVrmSceneGraph` が生成して `VRMScene` へ所有権を渡す基本構成要素。 */
export type VrmSceneGraph = {
    scene: Scene;
    vrmLight: VRMLight;
    gridHelper: GridHelper;
    indoorEffects?: VrmIndoorSceneEffects;
    vrmCamera: VRMCamera;
    vrmCharacterManager: VRMCharacterManager;
    quality: VrmSceneQualityCoordinator;
};

/** `VRMScene` の基本シーングラフと品質制御（Scene・光源・室内効果・品質調停・VRM 管理）を組み立てる。 */
export function createVrmSceneGraph(
    options: VRMSceneOptions,
    hooks?: {
        renderMetrics?: VrmRenderMetricsCollector;
        applyResolutionScale?: (scale: number) => void;
    },
): VrmSceneGraph {
    const scene = new Scene();
    const vrmLight = new VRMLight();
    scene.add(vrmLight.light, vrmLight.ambientLight);
    const gridHelper = new GridHelper(10, 10);
    gridHelper.visible = !options.indoorScene;
    scene.add(gridHelper);
    const indoorEffects = options.indoorScene
        ? new VrmIndoorSceneEffects(scene, vrmLight)
        : undefined;
    const quality = createVrmSceneQualityCoordinator({
        options,
        indoorEffects,
        renderMetrics: hooks?.renderMetrics,
        applyResolutionScale: hooks?.applyResolutionScale,
    });
    const vrmCamera = new VRMCamera(options.characterControlLayer);
    const vrmCharacterManager = new VRMCharacterManager({
        diagnostics: options.diagnostics,
        scene,
        vrmCamera,
        vrmUrl: options.vrmUrl,
        retainVrmUrl: options.retainVrmUrl,
        preparePortrait: options.preparePortrait,
        loadSignal: options.loadSignal,
        onModelBounds: indoorEffects
            ? (vrm, bounds) => indoorEffects.fitModel(vrm, bounds)
            : undefined,
        onModelAdopted: (vrm) => quality.onModelAdopted(vrm),
        enableInitialUpperBodyFraming: options.enableInitialUpperBodyFraming,
    });
    indoorEffects?.setConversationScene("room");
    return { scene, vrmLight, gridHelper, indoorEffects, vrmCamera, vrmCharacterManager, quality };
}
