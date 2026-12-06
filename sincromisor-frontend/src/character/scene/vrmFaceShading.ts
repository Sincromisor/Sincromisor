import { MToonMaterial, type VRM } from "@pixiv/three-vrm";

/** 顔の肌として区別できるMToon材質だけ、作者が指定した明暗の境界を柔らかくする。 */
export class VrmFaceShading {
    private readonly originals = new Map<MToonMaterial, number>();
    private scale = 1;

    /** 交換前の材質を復元し、次のモデルには現在のシーンの係数を適用する。 */
    setModel(vrm: VRM): void {
        for (const [material, original] of this.originals) material.shadingToonyFactor = original;
        this.originals.clear();
        for (const material of vrm.materials ?? []) {
            if (
                material instanceof MToonMaterial &&
                !material.isOutline &&
                /(?:^|_)face_\d+_skin\b/i.test(material.name)
            ) {
                this.originals.set(material, material.shadingToonyFactor);
            }
        }
        this.applyScale();
    }

    /** 係数1は作者設定。切替を繰り返しても調整が重ならないよう元の値から計算する。 */
    setScale(scale: number): void {
        if (this.scale === scale) return;
        this.scale = scale;
        this.applyScale();
    }

    private applyScale(): void {
        for (const [material, original] of this.originals)
            material.shadingToonyFactor = original * this.scale;
    }
}
