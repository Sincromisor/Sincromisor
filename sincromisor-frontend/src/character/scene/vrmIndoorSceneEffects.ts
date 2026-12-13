import type { VRM } from "@pixiv/three-vrm";
import type { Box3, Scene } from "three";
import { type ConversationSceneId, resolveConversationScene } from "./conversationScenes";
import { VrmContactShadow } from "./vrmContactShadow";
import { VrmFaceShading } from "./vrmFaceShading";
import type { VRMLight } from "./vrmLight";
import { type UpperBodyShadowRenderer, VrmUpperBodyShadows } from "./vrmUpperBodyShadows";
import type { WindowEnvironment } from "./windowEnvironment";

/**
 * 通常ページ（`indoorScene: true`）の照明・床影・顔陰影・上半身落ち影の同期を所有する。
 * 描画器の非同期初期化より先にモデル境界やシーン選択が届いても保持し、描画器確定後に反映する。
 */
export class VrmIndoorSceneEffects {
    private readonly contactShadow = new VrmContactShadow();
    private readonly faceShading = new VrmFaceShading();
    private upperBodyShadows?: VrmUpperBodyShadows;
    private latestModelBounds?: { vrm: VRM; bounds: Box3 };
    private conversationScene?: ReturnType<typeof resolveConversationScene>;
    private windowLightKey?: string;

    constructor(
        private readonly scene: Scene,
        private readonly vrmLight: VRMLight,
    ) {
        this.scene.add(this.contactShadow);
    }

    /** 描画器が確定した時点で上半身の落ち影制御を生成し、保留済みのモデル・シーン設定を適用する。 */
    attachRenderer(renderer: UpperBodyShadowRenderer): void {
        // 描画器再構築時は旧制御の投影・受影フラグと影強度を元値へ戻してから新制御へ初期値を記録させる。
        this.upperBodyShadows?.setEnabled(
            false,
            this.conversationScene?.lighting.direction ?? [0, 1, 0],
        );
        this.upperBodyShadows = new VrmUpperBodyShadows(this.vrmLight.light, this.scene, renderer);
        if (this.latestModelBounds) {
            this.upperBodyShadows.fitModel(
                this.latestModelBounds.vrm,
                this.latestModelBounds.bounds,
            );
        }
        if (this.conversationScene) {
            this.upperBodyShadows.setEnabled(
                this.conversationScene.upperBodyShadows,
                this.conversationScene.lighting.direction,
            );
        }
    }

    /** 採用したモデルと境界を床影・落ち影・顔陰影へ反映する。 */
    fitModel(vrm: VRM, bounds: Box3): void {
        this.latestModelBounds = { vrm, bounds };
        this.contactShadow.fitModel(vrm, bounds);
        this.upperBodyShadows?.fitModel(vrm, bounds);
        this.faceShading.setModel(vrm);
    }

    /** 人物の可視状態に合わせて床影の表示を切り替える。 */
    setCharacterVisible(visible: boolean): void {
        this.contactShadow.visible = visible;
    }

    /** 通常ページの定義を表示中の光源と床影へ反映する。 */
    setConversationScene(id: ConversationSceneId, environment?: WindowEnvironment): void {
        const nextScene = resolveConversationScene(id);
        const key =
            environment && `${environment.month}/${environment.hour}/${environment.weather}`;
        if (nextScene === this.conversationScene && key === this.windowLightKey) return;
        this.windowLightKey = key;
        this.conversationScene = nextScene;
        this.vrmLight.applyLighting(environment?.lighting ?? nextScene.lighting, this.scene);
        this.contactShadow.material.visible = nextScene.contactShadow;
        this.upperBodyShadows?.setEnabled(nextScene.upperBodyShadows, nextScene.lighting.direction);
        this.faceShading.setScale(nextScene.faceToonyScale);
    }

    /** 品質制御などから上半身落ち影の有効状態を上書きする。 */
    setUpperBodyShadowsEnabled(enabled: boolean): void {
        if (!this.conversationScene) return;
        this.upperBodyShadows?.setEnabled(
            enabled && this.conversationScene.upperBodyShadows,
            this.conversationScene.lighting.direction,
        );
    }
}

/** `VRMScene.setConversationScene` の通常経路・単体試験互換経路を1か所で切り替えて適用する。 */
export function applySceneConversationSetting(params: {
    id: ConversationSceneId;
    environment?: WindowEnvironment;
    indoorEffects?: VrmIndoorSceneEffects;
    scene: Scene;
    vrmLight: VRMLight;
    contactShadow?: VrmContactShadow;
    standalone?: { scene: ReturnType<typeof resolveConversationScene>; key?: string };
}): { scene: ReturnType<typeof resolveConversationScene>; key?: string } | undefined {
    if (params.indoorEffects) {
        params.indoorEffects.setConversationScene(params.id, params.environment);
        return params.standalone;
    }
    if (!params.contactShadow) return params.standalone;
    return applyStandaloneConversationScene({
        id: params.id,
        environment: params.environment,
        scene: params.scene,
        vrmLight: params.vrmLight,
        contactShadow: params.contactShadow,
        previousScene: params.standalone?.scene,
        previousKey: params.standalone?.key,
    });
}

/** 既存単体試験の直接注入（contactShadow のみ保持）向けにシーン定義を適用する。 */
export function applyStandaloneConversationScene(params: {
    id: ConversationSceneId;
    environment?: WindowEnvironment;
    scene: Scene;
    vrmLight: VRMLight;
    contactShadow: VrmContactShadow;
    previousScene?: ReturnType<typeof resolveConversationScene>;
    previousKey?: string;
}): { scene: ReturnType<typeof resolveConversationScene>; key?: string } {
    const nextScene = resolveConversationScene(params.id);
    const key =
        params.environment &&
        `${params.environment.month}/${params.environment.hour}/${params.environment.weather}`;
    if (nextScene === params.previousScene && key === params.previousKey) {
        return { scene: nextScene, key };
    }
    params.vrmLight.applyLighting(params.environment?.lighting ?? nextScene.lighting, params.scene);
    params.contactShadow.material.visible = nextScene.contactShadow;
    return { scene: nextScene, key };
}
