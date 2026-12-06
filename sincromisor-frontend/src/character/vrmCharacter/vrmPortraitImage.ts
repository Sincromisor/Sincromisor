import type { VRM } from "@pixiv/three-vrm";
import { frontendLogger } from "../../shared/logging/appLogger";
import { captureVrmFace, PORTRAIT_SIZE } from "./vrmFacePortrait";

/** Blobは表示・保存用。変換できない内蔵画像はローダー所有のURLのまま表示できる。 */
export type VrmPortraitImage = Blob | string | undefined;

/** 保存画像がある場合は取得を省き、候補の採用成功後にだけ呼ぶ表示処理を返す。 */
export type PrepareVrmPortrait = (
    readPortrait: () => Promise<VrmPortraitImage>,
    isCurrent: () => boolean,
    modelUrl: string,
) => Promise<(() => void) | undefined>;

/** 採用候補の初期姿勢でアイコンを用意する。撮影失敗時にも利用可能な作者の画像を返す。 */
export async function getVrmPortrait(vrm: VRM): Promise<VrmPortraitImage> {
    const image = vrm.meta.metaVersion === "1" ? vrm.meta.thumbnailImage : undefined;
    let fallback: VrmPortraitImage = image?.src || undefined;
    if (image) {
        try {
            if (!image.complete) await image.decode();
            const { canvas, transparent } = inspectThumbnail(image);
            const blob = await new Promise<Blob | null>((resolve) =>
                canvas.toBlob(resolve, "image/png"),
            );
            fallback = blob ?? fallback;
            if (transparent && fallback) return fallback;
        } catch (error) {
            frontendLogger.warn("Failed to inspect VRM thumbnail.", { error });
            if (!image.naturalWidth) fallback = undefined;
        }
    }
    try {
        return await captureVrmFace(vrm);
    } catch (error) {
        frontendLogger.warn("Failed to capture VRM portrait.", { error });
        return fallback;
    }
}

/** 縦横比を保って正方形へ収め、追加した余白を除く画像の外周で背景の透過を判定する。 */
function inspectThumbnail(image: HTMLImageElement) {
    const scale = PORTRAIT_SIZE / Math.max(image.naturalWidth, image.naturalHeight);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const x = Math.floor((PORTRAIT_SIZE - width) / 2);
    const y = Math.floor((PORTRAIT_SIZE - height) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = PORTRAIT_SIZE;
    const context = canvas.getContext("2d");
    if (!context || !image.naturalWidth || !image.naturalHeight)
        throw new Error("Unavailable VRM thumbnail");
    context.drawImage(image, x, y, width, height);
    const { data } = context.getImageData(x, y, width, height);
    const alpha = (column: number, row: number) => data[4 * (row * width + column) + 3];
    for (let i = 0; i < width; i++) {
        if (alpha(i, 0) < 255 || alpha(i, height - 1) < 255) return { canvas, transparent: true };
    }
    for (let i = 0; i < height; i++) {
        if (alpha(0, i) < 255 || alpha(width - 1, i) < 255) return { canvas, transparent: true };
    }
    return { canvas, transparent: false };
}
