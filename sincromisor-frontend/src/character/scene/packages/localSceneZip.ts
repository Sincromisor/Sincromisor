import { LocalSceneImportError } from "./localSceneImportError";
import { validatedSceneImage } from "./sceneImageValidation";
import { packageAssets, parseScenePackage, type ScenePackage } from "./scenePackage";
import { readSceneZipDirectory, sceneZipLimits } from "./sceneZipDirectory";
import { extractSceneZipEntry } from "./sceneZipExtract";

/**
 * 個人パッケージの定義と、参照するパッケージ内相対パスをキーにした画像Blobの集合。
 * 保存・取得する単位であり、表示用のBlob URLの生成・解放は利用する側で行う。
 */
export interface LocalScenePackage {
    definition: ScenePackage;
    assets: Readonly<Record<string, Blob>>;
}

/**
 * 入力ZIPから妥当な定義と必要な画像を抽出し、保存用の個人パッケージを組み立てる。
 * 入力の項目・サイズ・参照先を先に検査し、画像の実デコードまで完了してから返す。
 * いずれかの項目が不正な場合は例外を投げ、保存領域の内容は変更しない。
 */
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
