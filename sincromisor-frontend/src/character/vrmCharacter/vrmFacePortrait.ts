import type { VRM } from "@pixiv/three-vrm";
import { AmbientLight, Box3, DirectionalLight, MathUtils, OrthographicCamera, Scene } from "three";
import { createWebGpuVrmRenderer } from "../scene/vrmRendererBackend";
import { ArmBoneController } from "./armBoneController";
import { getFacePortraitFrame } from "./vrmInitialUpperBodyFraming";

export const PORTRAIT_SIZE = 128;

/**
 * 128×128 静止画撮影専用の一時描画器を生成する。
 *
 * 共通生成処理の `page: "portrait"`（`forceWebGL: true` 固定の WebGPURenderer）を使い、
 * WebGPU デバイスの都度確保と `toBlob()` の提示タイミング差を避ける。
 */
async function createPortraitRenderer() {
    const { renderer } = await createWebGpuVrmRenderer({
        page: "portrait",
        width: PORTRAIT_SIZE,
        height: PORTRAIT_SIZE,
        pixelRatio: 1,
        updateStyle: false,
    });
    return renderer;
}

/** 待機姿勢のモデルを斜めから撮り、顔と肩が吹き出し側を向く透過画像を作る。 */
export async function captureVrmFace(vrm: VRM): Promise<Blob> {
    const model = vrm.scene;
    if (model.parent) throw new Error("Portrait capture requires an unattached VRM");
    model.updateMatrixWorld(true);
    const { center, halfSize } = getFacePortraitFrame(vrm, new Box3().setFromObject(model));
    const camera = new OrthographicCamera(
        -halfSize,
        halfSize,
        halfSize,
        -halfSize,
        0.001,
        halfSize * 20,
    );
    // 顔の中心を基準にカメラを左へ回すと、モデルの正面は画像内で右の吹き出し側を向く。
    camera.position.setFromCylindricalCoords(halfSize * 10, MathUtils.degToRad(-15), 0).add(center);
    camera.lookAt(center);
    const scene = new Scene();
    const light = new DirectionalLight(0xfff6eb, 1.7);
    light.position.set(-1, 2, 3);
    scene.add(light, new AmbientLight(0xffffff, 1.1));
    const normalizedPose = vrm.humanoid.getNormalizedPose();
    const rawPose = vrm.humanoid.getRawPose();
    let renderer: Awaited<ReturnType<typeof createPortraitRenderer>> | undefined;
    try {
        renderer = await createPortraitRenderer();
        scene.add(model);
        // 初回表示と同じ待機姿勢を固定時刻で適用し、描画用の骨にも転送する。
        new ArmBoneController(vrm).update(0);
        vrm.humanoid.update();
        await renderer.compileAsync(scene, camera);
        renderer.render(scene, camera);
        const canvas = renderer.domElement;
        // 描画バッファが破棄される前にPNGの書き出しを開始する。
        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error("Portrait encoding failed"));
            }, "image/png");
        });
    } finally {
        scene.remove(model);
        // 候補モデルをこの後の通常表示に渡すため、描画失敗時も両方の骨格を復元する。
        vrm.humanoid.setNormalizedPose(normalizedPose);
        vrm.humanoid.setRawPose(rawPose);
        model.updateMatrixWorld(true);
        renderer?.dispose();
    }
}
