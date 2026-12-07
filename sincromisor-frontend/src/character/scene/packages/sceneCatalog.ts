import { z } from "zod";
import { frontendLogger } from "../../../shared/logging/appLogger";
import { parseScenePackage } from "./scenePackage";
import { packageId } from "./scenePackageKey";
import { publishPackages, staticAssets } from "./sceneRegistry";

const catalogPath = "/scene-packages/";
const catalog = z.strictObject({ version: z.literal(1), scenes: z.array(z.unknown()) });

/** 管理者が配置した定義だけを取得する。一覧の表示では素材をダウンロードしない。 */
async function fetchDefinition(path: string, signal: AbortSignal) {
    const response = await fetch(catalogPath + path, {
        signal,
        redirect: "error",
        mode: "same-origin",
        cache: "no-cache",
    });
    if (response.status === 404 && path === "catalog.json") return { version: 1, scenes: [] };
    if (!response.ok) throw new Error(`背景定義を取得できません（${response.status}）。`);
    return response.json();
}

/** 破損した一件は一覧から除く。一時的な取得失敗を配布終了と判断しない。 */
export async function loadSceneCatalog(signal: AbortSignal) {
    try {
        const { scenes } = catalog.parse(await fetchDefinition("catalog.json", signal));
        const ids = new Set<string>(),
            duplicates = new Set<string>();
        for (const item of scenes) {
            const parsed = packageId.safeParse(item);
            if (!parsed.success) continue;
            if (ids.has(parsed.data)) duplicates.add(parsed.data);
            ids.add(parsed.data);
        }
        const packages = await Promise.all(
            [...ids]
                .filter((id) => !duplicates.has(id))
                .map(async (id) => {
                    try {
                        const manifest = parseScenePackage(
                            await fetchDefinition(id + "/scene.json", signal),
                        );
                        if (id !== manifest.id)
                            throw new Error("背景一覧と定義のIDが一致しません。");
                        return { manifest, open: () => staticAssets(catalogPath + id + "/") };
                    } catch (error) {
                        if (!signal.aborted)
                            frontendLogger.warn("配布背景の定義を読み込めません。", { id, error });
                        return undefined;
                    }
                }),
        );
        if (!signal.aborted)
            publishPackages(
                "catalog",
                packages.filter((pkg): pkg is NonNullable<typeof pkg> => pkg !== undefined),
                ids,
            );
    } catch (error) {
        if (!signal.aborted) frontendLogger.warn("配布背景の一覧を読み込めません。", { error });
    }
}
