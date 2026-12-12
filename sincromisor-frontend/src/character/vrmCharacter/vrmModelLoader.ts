import { MToonMaterialLoaderPlugin, VRMLoaderPlugin, VRMMetaLoaderPlugin } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import { type GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { frontendLogger } from "../../shared/logging/appLogger";

/** VRM読込時に生成する MToon 材質の種別。移行期間中は既定を標準材質に保つ。 */
export type VrmMaterialMode = "standard" | "node";

/** VRM読込オプション。材質種別は描画器の選択に合わせて呼び出し側が指定する。 */
export type LoadVrmModelOptions = {
    materialMode?: VrmMaterialMode;
};

/** VRMとサムネイルを読み込む。モデル反映・世代判定・URL利用終了は呼び出し元が所有する。 */
export function loadVrmModel(url: string, options: LoadVrmModelOptions = {}): Promise<GLTF> {
    const materialMode = options.materialMode ?? "standard";
    const loader = new GLTFLoader();
    loader.register(
        (parser) =>
            new VRMLoaderPlugin(parser, {
                metaPlugin: new VRMMetaLoaderPlugin(parser, { needThumbnailImage: true }),
                ...(materialMode === "node"
                    ? {
                          mtoonMaterialPlugin: new MToonMaterialLoaderPlugin(parser, {
                              materialType: MToonNodeMaterial,
                          }),
                      }
                    : {}),
            }),
    );
    return new Promise((resolve, reject) => {
        loader.load(
            url,
            resolve,
            (progress) => {
                frontendLogger.debug("Loading VRM model.", {
                    percent: (100 * progress.loaded) / progress.total,
                });
            },
            reject,
        );
    });
}
