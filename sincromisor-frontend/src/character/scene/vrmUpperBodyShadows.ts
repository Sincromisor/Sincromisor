import type { VRM } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import { type Box3, type DirectionalLight, type Material, Mesh, type Scene, Vector3 } from "three";

/** 上半身落ち影の有効化に必要な描画器の最小インターフェース。新旧描画器の両方を受け入れる。 */
export type UpperBodyShadowRenderer = {
    shadowMap: { enabled: boolean };
    readonly isWebGPURenderer?: boolean;
};

/**
 * `MToonNodeMaterial`（three-vrm #1912）では影が作者の陰色ではなく環境光側へ強く落ちるため、
 * `WebGPURenderer` 経路ではシャドウ強度を抑えて従来の落ち影の濃さへ近づける。
 */
const NODE_MATERIAL_SHADOW_INTENSITY = 0.55;

const clothingNames = new Set([
    "tops",
    "top",
    "shirt",
    "sleeve",
    "jacket",
    "coat",
    "uniform",
    "blouse",
]);

/** 顔と同じ材質の面を巻き込まないよう、胴体の肌は独立した顔材質がある場合だけ許す。 */
function isClothingReceiver(materials: Material[], separateFace: boolean): boolean {
    const surfaces = materials.filter(
        (material) => !("isOutline" in material && material.isOutline),
    );
    return (
        surfaces.length > 0 &&
        surfaces.every((material) => {
            if (material.transparent) return false;
            const name = material.name.toLowerCase().split(/[\s_.()-]+/);
            return (
                name.some((token) => clothingNames.has(token)) ||
                (separateFace && /(?:^|_)body_\d+_skin\b/i.test(material.name))
            );
        })
    );
}

/** 通常ページでモデルが投影する影を所有し、シーン離脱・モデル交換で個々の描画設定を戻す。 */
export class VrmUpperBodyShadows {
    private vrm?: VRM;
    private readonly direction = new Vector3();
    private readonly center = new Vector3();
    private height = 0;
    private enabled = false;
    private readonly originalShadowIntensity: number;
    private readonly original = new Map<Mesh, { castShadow: boolean; receiveShadow: boolean }>();

    constructor(
        private readonly light: DirectionalLight,
        private readonly scene: Scene,
        private readonly renderer: UpperBodyShadowRenderer,
    ) {
        light.castShadow = false;
        this.originalShadowIntensity = light.shadow.intensity;
    }

    /** 採用したモデルの胸を影の中心にする。交換前のモデルへの参照はここで手放す。 */
    fitModel(vrm: VRM, bounds: Box3): void {
        this.restoreMeshes();
        this.vrm = vrm;
        this.height = bounds.getSize(new Vector3()).y;
        bounds.getCenter(this.center);
        const chest =
            vrm.humanoid.getNormalizedBoneNode("upperChest") ??
            vrm.humanoid.getNormalizedBoneNode("chest");
        chest?.getWorldPosition(this.center);
        if (this.enabled) this.apply();
    }

    /** 光源の方向は室内定義に従い、投影に必要な距離・範囲だけをモデル寸法に合わせる。 */
    setEnabled(enabled: boolean, direction: readonly [number, number, number]): void {
        this.direction.set(...direction).normalize();
        if (this.enabled === enabled) {
            if (enabled && this.renderer.shadowMap.enabled) this.positionLight();
            return;
        }
        this.enabled = enabled;
        this.light.castShadow = enabled;
        if (enabled) {
            this.apply();
        } else {
            this.restoreMeshes();
            this.renderer.shadowMap.enabled = false;
            this.light.shadow.intensity = this.originalShadowIntensity;
            this.light.position.copy(this.direction);
            this.light.target.removeFromParent();
            this.light.target.position.set(0, 0, 0);
            this.light.target.updateMatrixWorld();
            this.light.shadow.dispose();
            this.light.shadow.map = null;
        }
    }

    private apply(): void {
        const { vrm, light, height } = this;
        if (!vrm || !Number.isFinite(height) || height <= 0) {
            this.renderer.shadowMap.enabled = false;
            return;
        }
        const separateFace =
            vrm.materials?.some((material) => /(?:^|_)face_\d+_skin\b/i.test(material.name)) ??
            false;
        vrm.scene.traverse((object) => {
            if (!(object instanceof Mesh)) return;
            this.original.set(object, {
                castShadow: object.castShadow,
                receiveShadow: object.receiveShadow,
            });
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            object.castShadow = materials.some(
                (material) =>
                    !material.transparent && !("isOutline" in material && material.isOutline),
            );
            object.receiveShadow = isClothingReceiver(materials, separateFace);
            // MToonも影ありのシェーダーへ切り替える。受影フラグだけでは再選択されない。
            for (const material of materials) material.needsUpdate = true;
        });
        this.positionLight();
        light.target.position.copy(this.center);
        this.scene.add(light.target);
        const radius = height * 0.5;
        Object.assign(light.shadow.camera, {
            left: -radius,
            right: radius,
            top: radius,
            bottom: -radius,
            near: height * 0.1,
            far: height * 4,
        });
        light.shadow.camera.updateProjectionMatrix();
        const usesNodeMaterial =
            this.renderer.isWebGPURenderer === true ||
            (vrm.materials?.some((material) => material instanceof MToonNodeMaterial) ?? false);
        light.shadow.intensity = usesNodeMaterial
            ? NODE_MATERIAL_SHADOW_INTENSITY
            : this.originalShadowIntensity;
        light.shadow.normalBias = height * 0.001;
        light.shadow.bias = -0.0001;
        this.renderer.shadowMap.enabled = true;
    }

    /** 胸を中心に光源を平行移動し、影の有無やモデル交換で照明方向が変わるのを防ぐ。 */
    private positionLight(): void {
        this.light.position
            .copy(this.direction)
            .multiplyScalar(this.height * 2)
            .add(this.center);
    }

    private restoreMeshes(): void {
        for (const [mesh, previous] of this.original) {
            Object.assign(mesh, previous);
            for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
                material.needsUpdate = true;
            }
        }
        this.original.clear();
    }
}
