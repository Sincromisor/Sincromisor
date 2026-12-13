import type { VRM } from "@pixiv/three-vrm";
import type { Box3, Scene } from "three";
import { type ConversationSceneId, resolveConversationScene } from "./conversationScenes";
import { VrmContactShadow } from "./vrmContactShadow";
import { VrmFaceShading } from "./vrmFaceShading";
import type { VRMLight } from "./vrmLight";
import type { VrmSceneQualityCoordinator } from "./vrmSceneQualityCoordinator";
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
    private activeLightDirection: readonly [number, number, number] = [0, 1, 0];
    /** 品質制御からの落ち影許可フラグ。シーン切替や描画器再接続後も保持する。 */
    private upperBodyShadowsAllowed = true;

    constructor(
        private readonly scene: Scene,
        private readonly vrmLight: VRMLight,
    ) {
        this.scene.add(this.contactShadow);
    }

    /** 描画器が確定した時点で上半身の落ち影制御を生成し、保留済みのモデル・シーン設定を適用する。 */
    attachRenderer(renderer: UpperBodyShadowRenderer): void {
        // 描画器再構築時は旧制御の投影・受影フラグと影強度を元値へ戻してから新制御へ初期値を記録させる。
        this.upperBodyShadows?.setEnabled(false, this.activeLightDirection);
        this.upperBodyShadows = new VrmUpperBodyShadows(this.vrmLight.light, this.scene, renderer);
        if (this.latestModelBounds) {
            this.upperBodyShadows.fitModel(
                this.latestModelBounds.vrm,
                this.latestModelBounds.bounds,
            );
        }
        if (this.conversationScene) {
            this.upperBodyShadows.setEnabled(
                this.upperBodyShadowsAllowed && this.conversationScene.upperBodyShadows,
                this.activeLightDirection,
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
        const activeLighting = environment?.lighting ?? nextScene.lighting;
        this.activeLightDirection = activeLighting.direction;
        this.vrmLight.applyLighting(activeLighting, this.scene);
        this.contactShadow.material.visible = nextScene.contactShadow;
        // 窓辺など動的光源シーンへ移る際も、影解除時に太陽方向を上書きしないよう現在の光源方向を渡す。
        this.upperBodyShadows?.setEnabled(
            this.upperBodyShadowsAllowed && nextScene.upperBodyShadows,
            this.activeLightDirection,
        );
        this.faceShading.setScale(nextScene.faceToonyScale);
    }

    /** 現在の会話シーン定義が上半身落ち影を有効としているかを返す。 */
    sceneUsesUpperBodyShadows(): boolean {
        return Boolean(this.conversationScene?.upperBodyShadows);
    }

    /** 現在の会話シーンが OBS 用透過シーンかを返す。 */
    isObsConversationScene(): boolean {
        return this.conversationScene?.id === "obs";
    }

    /** 品質制御などから上半身落ち影の許可状態を上書きし、シーン切替や復旧後も維持する。 */
    setUpperBodyShadowsEnabled(enabled: boolean): void {
        this.upperBodyShadowsAllowed = enabled;
        if (!this.conversationScene) return;
        this.upperBodyShadows?.setEnabled(
            this.upperBodyShadowsAllowed && this.conversationScene.upperBodyShadows,
            this.activeLightDirection,
        );
    }
}

/** `VRMScene.setConversationScene` の通常経路・単体試験互換経路と品質制御の OBS 固定同期を一括適用する。 */
export function applySceneConversationSetting(params: {
    id: ConversationSceneId;
    environment?: WindowEnvironment;
    indoorEffects?: VrmIndoorSceneEffects;
    quality?: VrmSceneQualityCoordinator;
    scene: Scene;
    vrmLight: VRMLight;
    contactShadow?: VrmContactShadow;
    standalone?: { scene: ReturnType<typeof resolveConversationScene>; key?: string };
}): { scene: ReturnType<typeof resolveConversationScene>; key?: string } | undefined {
    let next = params.standalone;
    if (params.indoorEffects) {
        params.indoorEffects.setConversationScene(params.id, params.environment);
    } else if (params.contactShadow) {
        next = applyStandaloneConversationScene({
            id: params.id,
            environment: params.environment,
            scene: params.scene,
            vrmLight: params.vrmLight,
            contactShadow: params.contactShadow,
            previousScene: params.standalone?.scene,
            previousKey: params.standalone?.key,
        });
    }
    params.quality?.onConversationSceneChanged(
        params.id === "obs" || Boolean(params.indoorEffects?.isObsConversationScene()),
    );
    return next;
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
