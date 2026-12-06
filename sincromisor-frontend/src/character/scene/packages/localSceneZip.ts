import { LocalSceneImportError } from "./localSceneImportError";
import { validatedSceneImage } from "./sceneImageValidation";
import { packageAssets, parseScenePackage, type ScenePackage } from "./scenePackage";
import { readSceneZipDirectory, sceneZipLimits } from "./sceneZipDirectory";
import { extractSceneZipEntry } from "./sceneZipExtract";

/** 定義と素材を同時に保存・取得する単位。Blob URLは表示側で管理する。 */
export interface LocalScenePackage {
    definition: ScenePackage;
    assets: Readonly<Record<string, Blob>>;
}

/** 保存領域に触れる前に、ZIP全体と必要な画像を検証する。 */
export async function readLocalSceneZip(file: Blob): Promise<LocalScenePackage> {
    if (file.size > sceneZipLimits.archive)
        throw new LocalSceneImportError("archiveLimit", "Scene ZIP size exceeded.");
    const buffer = await file.arrayBuffer();
    const entries = (() => {
        try {
            return readSceneZipDirectory(buffer);
        } catch (error) {
            if (error instanceof LocalSceneImportError) throw error;
            throw new LocalSceneImportError("archiveFormat", "Invalid scene ZIP.", error);
        }
    })();
    const manifest = entries.get("scene.json");
    if (!manifest)
        throw new LocalSceneImportError("manifestMissing", "Scene ZIP requires scene.json.");
    const manifestBytes = await extractSceneZipEntry(manifest);
    let definition: ScenePackage;
    try {
        const json: unknown = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
        );
        definition = parseScenePackage(json);
    } catch (error) {
        throw new LocalSceneImportError("manifestInvalid", "Invalid scene definition.", error);
    }
    const paths = packageAssets(definition);
    if (paths.some((path) => !entries.has(path)))
        throw new LocalSceneImportError("assetMissing", "Scene ZIP is missing a required image.");

    const assets: Record<string, Blob> = {};
    // 全エントリーの破損を検出するが、保存するのは定義から参照される画像だけ。
    for (const [path, entry] of entries) {
        if (path === "scene.json") continue;
        const bytes = await extractSceneZipEntry(entry);
        if (path.endsWith("/")) continue;
        const blob = await validatedSceneImage(path, bytes);
        if (paths.includes(path)) assets[path] = blob;
    }
    return { definition, assets };
}
