import type { Vector3 } from "three";
import { AmbientLight, DirectionalLight } from "three";

// VRMシーンの基本照明（指向性ライト + 環境光）。
// VRM360Scene では SphereVideo 由来の推定ライトへ毎フレームゆるやかに追従させる。
export class VRMLight {
    public readonly light: DirectionalLight;
    public readonly ambientLight: AmbientLight = new AmbientLight(0xffffff, 1.5);
    public posX: number = 0.0;
    public posY: number = 0.0;
    public posZ: number = 0.0;
    public intensity: number = 1.0;

    /** 室内では画面左上からの暖色光に、影側の表情を読める拡散光を足す。 */
    constructor(indoorScene = false) {
        this.light = new DirectionalLight(0xffffff, 1.0);
        this.light.castShadow = true;
        this.light.shadow.mapSize.width = 2048;
        this.light.shadow.mapSize.height = 2048;
        if (indoorScene) {
            this.light.color.set(0xffedd3);
            this.light.intensity = 1.7;
            this.light.position.set(-3, 4, 3).normalize();
            this.ambientLight.color.set(0xeaf1ff);
            this.ambientLight.intensity = 1.1;
        } else {
            this.light.position.set(0.0, 1.0, 5.0).normalize();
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
