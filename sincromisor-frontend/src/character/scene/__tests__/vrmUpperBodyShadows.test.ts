import type { VRM } from "@pixiv/three-vrm";
import {
    Box3,
    DirectionalLight,
    Group,
    Mesh,
    MeshStandardMaterial,
    Scene,
    Vector3,
    type WebGLRenderer,
} from "three";
import { expect, it } from "vitest";
import { VrmUpperBodyShadows } from "../vrmUpperBodyShadows";

it("顔を含む面を除外し、モデル交換とシーン離脱で元の描画設定を戻す", () => {
    const light = new DirectionalLight();
    const renderer = { shadowMap: { enabled: false } };
    const shadows = new VrmUpperBodyShadows(light, new Scene(), renderer as WebGLRenderer);
    const bounds = new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1.6, 0.5));
    const shirt = new MeshStandardMaterial({ name: "Tops_01_CLOTH" });
    const face = new MeshStandardMaterial({ name: "Face_00_SKIN" });
    const model = (materials: MeshStandardMaterial[]) => {
        const scene = new Group();
        const meshes = materials.map((material) => new Mesh(undefined, material));
        const mixed = new Mesh(undefined, materials);
        scene.add(...meshes, mixed);
        const vrm = { scene, materials, humanoid: { getNormalizedBoneNode: () => undefined } };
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
