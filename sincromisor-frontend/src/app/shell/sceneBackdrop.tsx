import { useEffect, useState } from "react";
import type { ConversationScene } from "../../character/scene/conversationScenes";
import type { RegisteredPackage, SceneAssets } from "../../character/scene/packages/sceneRegistry";
import type { WindowSettings } from "../../character/scene/windowEnvironment";
import { WindowBackdrop } from "./windowBackdrop";

/** 非同期の読み込みが選択解除後に終わった場合も、その表示の参照だけを解放する。 */
function useSceneAssets(pkg?: RegisteredPackage) {
    const [loaded, setLoaded] = useState<{ pkg: RegisteredPackage; assets: SceneAssets }>();
    useEffect(() => {
        if (!pkg) return;
        let active = true;
        let owned: SceneAssets | undefined;
        void Promise.resolve()
            .then(() => pkg.open())
            .then((assets) => {
                if (!active) {
                    assets.release();
                    return;
                }
                owned = assets;
                setLoaded({ pkg, assets });
            })
            .catch(() => {
                if (active) setLoaded(undefined);
            }); // 素材が利用できない場合は室内の下地を残す。
        return () => {
            active = false;
            owned?.release();
        };
    }, [pkg]);
    return loaded && loaded.pkg === pkg ? loaded.assets : undefined;
}

/** 本画面と設定のプレビューで素材の解決と切り抜きを共有する。 */
export function SceneBackdrop({
    scene,
    settings,
}: {
    scene: ConversationScene;
    settings: WindowSettings;
}) {
    const assets = useSceneAssets(scene.package);
    const art = scene.package?.manifest.art;
    if (art?.kind === "image" && assets)
        return <img className="sceneBackdropImage" alt="" src={assets.url(art.image)} />;
    if (art?.kind === "window" && assets)
        return <WindowBackdrop settings={settings} art={art} assets={assets} />;
    return null;
}
