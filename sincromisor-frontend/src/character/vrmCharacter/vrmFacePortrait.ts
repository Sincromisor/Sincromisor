import type { VRM } from "@pixiv/three-vrm";
import {
    AmbientLight,
    Box3,
    DirectionalLight,
    MathUtils,
    OrthographicCamera,
    Scene,
    WebGLRenderer,
} from "three";
import { ArmBoneController } from "./armBoneController";
import { getFacePortraitFrame } from "./vrmInitialUpperBodyFraming";

export const PORTRAIT_SIZE = 128;

/** 待機姿勢の顔を吹き出し側に向け、表示シーンへの採用前に透過背景で撮影する。 */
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
    camera.position.copy(center);
    camera.position.z += halfSize * 10;
    camera.lookAt(center);
    const scene = new Scene();
    const light = new DirectionalLight(0xfff6eb, 1.7);
    light.position.set(-1, 2, 3);
    scene.add(light, new AmbientLight(0xffffff, 1.1));
    const renderer = new WebGLRenderer({ alpha: true, antialias: true });
    const normalizedPose = vrm.humanoid.getNormalizedPose();
    const rawPose = vrm.humanoid.getRawPose();
    try {
        renderer.setSize(PORTRAIT_SIZE, PORTRAIT_SIZE, false);
        scene.add(model);
        // 初回表示と同じ待機姿勢を固定時刻で適用し、描画用の骨にも転送する。
        new ArmBoneController(vrm).update(0);
        // 正面カメラでは正のY軸回転が画面右の吹き出し側に当たる。首がないモデルは頭を使う。
        const face =
            vrm.humanoid.getNormalizedBoneNode("neck") ??
            vrm.humanoid.getNormalizedBoneNode("head");
        face?.rotateY(MathUtils.degToRad(15));
        vrm.humanoid.update();
        renderer.render(scene, camera);
        // 描画バッファが破棄される前にPNGの書き出しを開始する。
        return await new Promise<Blob>((resolve, reject) => {
            renderer.domElement.toBlob((blob) => {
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
        renderer.dispose();
        renderer.forceContextLoss();
    }
}
