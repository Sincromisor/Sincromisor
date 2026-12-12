import type { VRM } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import {
    Box3,
    DirectionalLight,
    Group,
    type Material,
    Mesh,
    MeshStandardMaterial,
    Scene,
    Vector3,
} from "three";
import { expect, it, vi } from "vitest";
import { VrmUpperBodyShadows } from "../vrmUpperBodyShadows";

it("顔を含む面を除外し、モデル交換とシーン離脱で元の描画設定を戻す", () => {
    const light = new DirectionalLight();
    const renderer = { shadowMap: { enabled: false } };
    const shadows = new VrmUpperBodyShadows(light, new Scene(), renderer);
    const bounds = new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1.6, 0.5));
    const shirt = new MeshStandardMaterial({ name: "Tops_01_CLOTH" });
    const face = new MeshStandardMaterial({ name: "Face_00_SKIN" });
    const model = (materials: Material[]) => {
        const scene = new Group();
        const meshes = materials.map((material) => new Mesh(undefined, material));
        const mixed = new Mesh(undefined, materials);
        scene.add(...meshes, mixed);
        const vrm = { scene, materials, humanoid: { getNormalizedBoneNode: () => undefined } };
        // reason: 影設定の切り替えと復元に必要な最小VRMスタブ。
        shadows.fitModel(vrm as unknown as VRM, bounds);
        return [...meshes, mixed];
    };
    shadows.setEnabled(true, [-3, 4, 3]);
    const first = model([shirt, face]);
    expect(first.map((mesh) => mesh.receiveShadow)).toEqual([true, false, false]);
    const second = model([new MeshStandardMaterial({ name: "Body_00_SKIN" })]);
    expect(first.every((mesh) => !mesh.castShadow && !mesh.receiveShadow)).toBe(true);
    expect(second.every((mesh) => !mesh.receiveShadow)).toBe(true);
    shadows.setEnabled(false, [-3, 4, 3]);
    expect(second.every((mesh) => !mesh.castShadow)).toBe(true);
    expect(renderer.shadowMap.enabled).toBe(false);
    expect(light.target.parent).toBeNull();
});

it("WebGPURendererとMToonNodeMaterialで輪郭線・透過・顔を除外し、影強度調整と離脱時解放を行う", () => {
    const light = new DirectionalLight();
    const disposeSpy = vi.spyOn(light.shadow, "dispose");
    const renderer = { shadowMap: { enabled: false }, isWebGPURenderer: true };
    const shadows = new VrmUpperBodyShadows(light, new Scene(), renderer);
    const bounds = new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1.6, 0.5));

    const tops = new MToonNodeMaterial({ name: "N00_000_00_Tops_01_CLOTH" });
    const topsOutline = new MToonNodeMaterial({ name: "N00_000_00_Tops_01_CLOTH" });
    topsOutline.isOutline = true;
    const transparentCloth = new MToonNodeMaterial({ name: "Tops_Lace", transparent: true });
    const face = new MToonNodeMaterial({ name: "N00_000_00_Face_00_SKIN" });

    const group = new Group();
    const topsMesh = new Mesh(undefined, [tops, topsOutline]);
    const transparentMesh = new Mesh(undefined, transparentCloth);
    const faceMesh = new Mesh(undefined, face);
    group.add(topsMesh, transparentMesh, faceMesh);
    const vrm = {
        scene: group,
        materials: [tops, topsOutline, transparentCloth, face],
        humanoid: { getNormalizedBoneNode: () => undefined },
    };
    // reason: MToonNodeMaterial の投影・受影判定と解放を検証する最小VRMスタブ。
    shadows.fitModel(vrm as unknown as VRM, bounds);
    shadows.setEnabled(true, [-3, 4, 3]);

    expect(topsMesh.castShadow).toBe(true);
    expect(topsMesh.receiveShadow).toBe(true);
    expect(transparentMesh.castShadow).toBe(false);
    expect(transparentMesh.receiveShadow).toBe(false);
    expect(faceMesh.castShadow).toBe(true);
    expect(faceMesh.receiveShadow).toBe(false);
    expect(light.shadow.intensity).toBeLessThan(1);
    expect(renderer.shadowMap.enabled).toBe(true);

    shadows.setEnabled(false, [-3, 4, 3]);
    expect(disposeSpy).toHaveBeenCalledOnce();
    expect(light.shadow.intensity).toBe(1);
    expect(renderer.shadowMap.enabled).toBe(false);
    expect(topsMesh.receiveShadow).toBe(false);
});
