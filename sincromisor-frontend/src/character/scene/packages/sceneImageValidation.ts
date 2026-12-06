// 画像デコーダーに渡す前にPNG/WebPの寸法を検査する。
// 宣言だけでは画像の内容を保証できないため、次にブラウザーで実際にデコードする。
import { LocalSceneImportError } from "./localSceneImportError";

/**
 * 登録できる画像1枚の寸法上限。dimensionは各辺の画素数、pixelsは幅と高さの積。
 * 窓辺の同梱画像を受け入れつつ、デコード時に必要となる画素領域を制限する。
 */
export const sceneImageLimits = { dimension: 4096, pixels: 16 * 1024 * 1024 } as const;

function checkSize(width: number, height: number): void {
    if (
        width < 1 ||
        height < 1 ||
        width > sceneImageLimits.dimension ||
        height > sceneImageLimits.dimension ||
        width * height > sceneImageLimits.pixels
    )
        throw new LocalSceneImportError("imageLimit", "Scene image dimensions exceeded.");
}

function invalidImage(): never {
    throw new LocalSceneImportError("imageInvalid", "Invalid or unsupported scene image.");
}

/** PNGの署名・IHDR・チャンクの範囲を検査し、静止画としてデコードできる設定に絞る。 */
function pngSize(view: DataView): void {
    if (
        view.byteLength < 33 ||
        view.getUint32(0) !== 0x89504e47 ||
        view.getUint32(4) !== 0x0d0a1a0a ||
        view.getUint32(8) !== 13 ||
        view.getUint32(12) !== 0x49484452
    )
        invalidImage();
    checkSize(view.getUint32(16), view.getUint32(20));
    // IENDまで揃っている静止PNGだけを扱う。
    let cursor = 8;
    while (cursor + 12 <= view.byteLength) {
        const size = view.getUint32(cursor);
        const type = view.getUint32(cursor + 4);
        cursor += 12 + size;
        if (cursor > view.byteLength || type === 0x6163544c) invalidImage();
        if (type === 0x49454e44 && size === 0 && cursor === view.byteLength) return;
    }
    invalidImage();
}

function uint24(view: DataView, offset: number): number {
    return view.getUint16(offset, true) + view.getUint8(offset + 2) * 65536;
}

/**
 * WebPの各チャンクからデコードに必要な寸法を検査する。
 * VP8Xのキャンバスと実際のVP8/VP8Lフレームの両方に制限を適用し、フレームを含むチャンクだけtrueを返す。
 */
function checkWebpChunk(view: DataView, offset: number, size: number, type: number): boolean {
    if (type === 0x56503858) {
        // VP8X: 拡張WebPのキャンバス
        if (size !== 10 || view.getUint8(offset) & 2) invalidImage();
        checkSize(uint24(view, offset + 4) + 1, uint24(view, offset + 7) + 1);
    } else if (type === 0x56503820) {
        // VP8: 非可逆圧縮のフレーム
        if (
            size < 10 ||
            view.getUint8(offset + 3) !== 0x9d ||
            view.getUint16(offset + 4, true) !== 0x2a01
        )
            invalidImage();
        checkSize(
            view.getUint16(offset + 6, true) & 0x3fff,
            view.getUint16(offset + 8, true) & 0x3fff,
        );
        return true;
    } else if (type === 0x5650384c) {
        // VP8L: 可逆圧縮のフレーム
        if (size < 5 || view.getUint8(offset) !== 0x2f) invalidImage();
        const bits = view.getUint32(offset + 1, true);
        checkSize((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
        return true;
    } else if (type === 0x414e494d || type === 0x414e4d46) invalidImage();
    return false;
}

/** RIFFコンテナー全体の範囲を検査し、静止画1枚に限定する。 */
function webpSize(view: DataView): void {
    if (
        view.byteLength < 20 ||
        view.getUint32(0) !== 0x52494646 ||
        view.getUint32(8) !== 0x57454250 ||
        view.getUint32(4, true) + 8 !== view.byteLength
    )
        invalidImage();
    let cursor = 12;
    let frames = 0;
    while (cursor + 8 <= view.byteLength) {
        const type = view.getUint32(cursor);
        const size = view.getUint32(cursor + 4, true);
        const next = cursor + 8 + size + (size % 2);
        if (next > view.byteLength) invalidImage();
        if (checkWebpChunk(view, cursor + 8, size, type)) frames++;
        cursor = next;
    }
    if (cursor !== view.byteLength || frames !== 1) invalidImage();
}

/**
 * 共通形式で許可された画像パスと展開済みのバイト列を受け取り、保存用のBlobを返す。
 * デコード前には画像形式と宣言寸法を検査し、デコード後も実寸法を照合する。
 * 検査用のImageBitmapは成功・失敗にかかわらずこの関数で解放する。
 */
export async function validatedSceneImage(
    path: string,
    bytes: Uint8Array<ArrayBuffer>,
): Promise<Blob> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const png = path.endsWith(".png");
    if (png) pngSize(view);
    else webpSize(view);

    const blob = new Blob([bytes], { type: png ? "image/png" : "image/webp" });
    const bitmap = await createImageBitmap(blob).catch((error: unknown) => {
        throw new LocalSceneImportError("imageInvalid", "Scene image decoding failed.", error);
    });
    try {
        checkSize(bitmap.width, bitmap.height);
    } finally {
        bitmap.close();
    }
    return blob;
}
