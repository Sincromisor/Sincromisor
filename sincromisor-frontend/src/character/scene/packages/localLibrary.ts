import { listLocalScenePackages, readLocalScenePackage } from "./localScenePackages";
import { publishPackages, type SceneAssets } from "./sceneRegistry";

let generation = 0;

/** 個人素材のBlob URLは表示単位で必要なものだけ作り、切り替え時にまとめて解放する。 */
async function openLocalAssets(id: string): Promise<SceneAssets> {
    const stored = await readLocalScenePackage(id);
    if (!stored) throw new Error("選んだ個人背景は削除されています。");
    const blobs = new Map(Object.entries(stored.assets));
    const urls = new Map<string, string>();
    return {
        url(path) {
            const current = urls.get(path);
            if (current) return current;
            const blob = blobs.get(path);
            if (!blob) throw new Error("背景の素材が見つかりません。");
            const url = URL.createObjectURL(blob);
            urls.set(path, url);
            return url;
        },
        release() {
            for (const url of urls.values()) URL.revokeObjectURL(url);
            urls.clear();
            blobs.clear();
        },
    };
}

/** 起動時と編集後は定義だけを取得する。遅れて届いた古い一覧は反映しない。 */
export async function refreshLocalLibrary() {
    const revision = ++generation;
    const definitions = await listLocalScenePackages();
    if (revision !== generation) return;
    publishPackages(
        "local",
        definitions.map((manifest) => ({ manifest, open: () => openLocalAssets(manifest.id) })),
    );
}
