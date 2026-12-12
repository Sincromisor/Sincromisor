import { MToonMaterial, type VRM } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import { describe, expect, it } from "vitest";
import { VrmFaceShading } from "../vrmFaceShading";

function makeModel(materials: Array<MToonMaterial | MToonNodeMaterial>): VRM {
    // reason: 顔陰影の適用対象（materials 配列）だけを検証するための最小ダミーVRM。
    return { materials } as unknown as VRM;
}

describe("VrmFaceShading with MToonNodeMaterial", () => {
    it("MToonNodeMaterial の顔の肌だけに係数を反映し、輪郭線・他材質に影響せず累積・参照残置しない", () => {
        const faceSkin = new MToonNodeMaterial({ name: "N00_000_00_Face_00_SKIN" });
        faceSkin.shadingToonyFactor = 0.9;
        const faceOutline = new MToonNodeMaterial({ name: "N00_000_00_Face_00_SKIN" });
        faceOutline.isOutline = true;
        faceOutline.shadingToonyFactor = 0.9;
        const hair = new MToonNodeMaterial({ name: "N00_000_00_Hair_00_HAIR" });
        hair.shadingToonyFactor = 0.8;

        const shading = new VrmFaceShading();
        shading.setModel(makeModel([faceSkin, faceOutline, hair]));

        shading.setScale(0.4);
        expect(faceSkin.shadingToonyFactor).toBeCloseTo(0.36, 5);
        expect(faceOutline.shadingToonyFactor).toBeCloseTo(0.9, 5);
        expect(hair.shadingToonyFactor).toBeCloseTo(0.8, 5);

        // 複数回往復しても元の作者設定を基準に計算され累積しない。
        shading.setScale(1);
        expect(faceSkin.shadingToonyFactor).toBeCloseTo(0.9, 5);
        shading.setScale(0.4);
        expect(faceSkin.shadingToonyFactor).toBeCloseTo(0.36, 5);

        // モデル交換時は旧モデルの材質を復元して参照を手放し、新モデルへ現在の係数を適用する。
        const nextFaceSkin = new MToonNodeMaterial({ name: "Face_01_SKIN" });
        nextFaceSkin.shadingToonyFactor = 0.75;
        shading.setModel(makeModel([nextFaceSkin]));
        expect(faceSkin.shadingToonyFactor).toBeCloseTo(0.9, 5);
        expect(nextFaceSkin.shadingToonyFactor).toBeCloseTo(0.3, 5);

        // 新モデルへ係数を戻しても旧モデルの値は変わらない。
        shading.setScale(1);
        expect(nextFaceSkin.shadingToonyFactor).toBeCloseTo(0.75, 5);
        expect(faceSkin.shadingToonyFactor).toBeCloseTo(0.9, 5);
    });

    it("移行期間中は従来の MToonMaterial でも同じ陰影調整を維持する", () => {
        const legacyFace = new MToonMaterial({ name: "Face_00_SKIN" });
        legacyFace.shadingToonyFactor = 0.8;
        const shading = new VrmFaceShading();
        shading.setModel(makeModel([legacyFace]));
        shading.setScale(0.4);
        expect(legacyFace.shadingToonyFactor).toBeCloseTo(0.32, 5);
        shading.setScale(1);
        expect(legacyFace.shadingToonyFactor).toBeCloseTo(0.8, 5);
    });
});
