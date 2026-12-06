import type { VRM } from "@pixiv/three-vrm";
import {
    AmbientLight,
    Box3,
    DirectionalLight,
    OrthographicCamera,
    Scene,
    WebGLRenderer,
} from "three";
import { getFacePortraitFrame } from "./vrmInitialUpperBodyFraming";

export const PORTRAIT_SIZE = 128;

/** 表示シーンに採用する前のモデルを正面から撮る。撮影専用のカメラ・照明・描画先を使う。 */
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
    try {
        renderer.setSize(PORTRAIT_SIZE, PORTRAIT_SIZE, false);
        scene.add(model);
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
        renderer.dispose();
        renderer.forceContextLoss();
    }
}
