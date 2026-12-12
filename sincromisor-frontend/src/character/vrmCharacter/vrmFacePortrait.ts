import type { VRM } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import {
    AmbientLight,
    Box3,
    DirectionalLight,
    MathUtils,
    OrthographicCamera,
    Scene,
    WebGLRenderer,
} from "three";
import { createWebGpuVrmRenderer } from "../scene/vrmRendererBackend";
import { ArmBoneController } from "./armBoneController";
import { getFacePortraitFrame } from "./vrmInitialUpperBodyFraming";

export const PORTRAIT_SIZE = 128;

/** 撮影用一時描画器の最小インターフェース。移行中は新旧描画器を共通手順で扱う。 */
type PortraitRendererHandle = {
    domElement: HTMLCanvasElement;
    render: (scene: Scene, camera: OrthographicCamera) => Promise<void> | void;
    dispose: () => void;
};

/** 候補モデルが NodeMaterial 系で構成されているか判定する（移行期間中の旧材質互換用）。 */
function usesNodeMaterial(vrm: VRM): boolean {
    if (vrm.materials?.some((material) => material instanceof MToonNodeMaterial)) {
        return true;
    }
    let found = false;
    vrm.scene.traverse((object) => {
        if (found || !("material" in object)) return;
        const raw = object.material;
        const materials = Array.isArray(raw) ? raw : [raw];
        if (materials.some((material) => material instanceof MToonNodeMaterial)) {
            found = true;
        }
    });
    return found;
}

/**
 * 128×128 静止画撮影専用の一時描画器を生成する。
 *
 * 新材質では共通生成処理の `page: "portrait"`（`forceWebGL: true` 固定の WebGPURenderer）を使い、
 * WebGPU デバイスの都度確保と `toBlob()` の提示タイミング差を避ける。
 */
async function createPortraitRenderer(useNodeRenderer: boolean): Promise<PortraitRendererHandle> {
    if (useNodeRenderer) {
        const { renderer } = await createWebGpuVrmRenderer({
            page: "portrait",
            width: PORTRAIT_SIZE,
            height: PORTRAIT_SIZE,
            pixelRatio: 1,
            updateStyle: false,
        });
        return {
            domElement: renderer.domElement,
            render: async (scene, camera) => {
                await renderer.compileAsync(scene, camera);
                renderer.render(scene, camera);
            },
            dispose: () => {
                renderer.dispose();
            },
        };
    }
    const legacy = new WebGLRenderer({ alpha: true, antialias: true });
    legacy.setSize(PORTRAIT_SIZE, PORTRAIT_SIZE, false);
    return {
        domElement: legacy.domElement,
        render: (scene, camera) => {
            legacy.render(scene, camera);
        },
        dispose: () => {
            legacy.dispose();
            legacy.forceContextLoss();
        },
    };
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
    let rendererHandle: PortraitRendererHandle | undefined;
    try {
        rendererHandle = await createPortraitRenderer(usesNodeMaterial(vrm));
        scene.add(model);
        // 初回表示と同じ待機姿勢を固定時刻で適用し、描画用の骨にも転送する。
        new ArmBoneController(vrm).update(0);
        vrm.humanoid.update();
        await rendererHandle.render(scene, camera);
        const canvas = rendererHandle.domElement;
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
        rendererHandle?.dispose();
    }
}
