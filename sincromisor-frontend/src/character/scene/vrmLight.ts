import type { Scene, Vector3 } from "three";
import { AmbientLight, DirectionalLight, HemisphereLight } from "three";

import type { ConversationLighting } from "./conversationScenes";

// VRMシーンの基本照明（指向性ライト + 環境光）。
// VRM360Scene では SphereVideo 由来の推定ライトへ動画フレーム変化時にゆるやかに追従させる。
export class VRMLight {
    public readonly light: DirectionalLight;
    public readonly ambientLight: AmbientLight = new AmbientLight(0xffffff, 1.5);
    private readonly hemisphere = new HemisphereLight();
    public posX: number = 0.0;
    public posY: number = 0.0;
    public posZ: number = 0.0;
    public intensity: number = 1.0;

    /** 派生ページも使う基本光源を作る。通常ページの設定は選択時に適用する。 */
    constructor() {
        this.light = new DirectionalLight(0xffffff, 1.0);
        this.light.castShadow = true;
        this.light.shadow.mapSize.set(2048, 2048);
        this.light.position.set(0, 1, 5).normalize();
    }

    /** 描画中の光源を再利用し、カメラとモデルを保持したまま室内照明を切り替える。 */
    applyLighting(lighting: ConversationLighting, scene: Scene): void {
        this.light.color.set(lighting.keyColor);
        this.light.intensity = lighting.keyIntensity;
        this.light.position.set(...lighting.direction).normalize();
        this.ambientLight.color.set(lighting.ambientColor);
        this.ambientLight.intensity = lighting.ambientIntensity;
        if (lighting.hemisphere) {
            const { sky, ground, intensity } = lighting.hemisphere;
            this.hemisphere.color.set(sky);
            this.hemisphere.groundColor.set(ground);
            this.hemisphere.intensity = intensity;
            scene.add(this.hemisphere);
        } else {
            this.hemisphere.removeFromParent();
        }
    }

    // 360動画から得たライト位置の急変を抑えるため、移動平均でなめらかに追従する。
    setPotision(position: Vector3): void {
        this.posX = (this.posX + position.x) / 2;
        this.posY = (this.posY + position.y) / 2;
        this.posZ = (this.posZ + position.z) / 2;
        this.light.position.set(this.posX, this.posY, this.posZ).normalize();
    }

    // 照度も同様に平滑化して、フレームごとのチラつきを減らす。
    setIntensity(intensity: number): void {
        this.intensity = (this.intensity + intensity) / 2;
        this.light.intensity = this.intensity;
    }
}
