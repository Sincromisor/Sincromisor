import { LocalSceneImportError } from "./localSceneImportError";
import type { SceneZipEntry } from "./sceneZipDirectory";

// ZIPのCRC-32を展開結果と照合する。非圧縮方式も含めて欠損・破損を検出する。
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
}

/** 展開結果を検査済みの宣言サイズのバッファーに収め、サイズが一致しない場合は中断する。 */
async function readBounded(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    size: number,
): Promise<Uint8Array<ArrayBuffer>> {
    const result = new Uint8Array(size);
    let offset = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > result.length)
            throw new LocalSceneImportError("archiveLimit", "ZIP entry size exceeded.");
        result.set(value, offset);
        offset += value.byteLength;
    }
    if (offset !== result.length)
        throw new LocalSceneImportError("archiveCorrupt", "ZIP entry size mismatch.");
    return result;
}

/** Deflateの展開ストリームを所有し、展開終了または失敗時には読み取りを終了する。 */
async function decompress(entry: SceneZipEntry): Promise<Uint8Array<ArrayBuffer>> {
    if (typeof DecompressionStream === "undefined")
        throw new LocalSceneImportError("unsupported", "ZIP decompression is unavailable.");
    const reader = new Blob([entry.compressed])
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"))
        .getReader();
    try {
        return await readBounded(reader, entry.size);
    } catch (error) {
        if (error instanceof LocalSceneImportError) throw error;
        throw new LocalSceneImportError("archiveCorrupt", "ZIP decompression failed.", error);
    } finally {
        // 破損ストリームではcancelも失敗するため、元の展開エラーを優先する。
        try {
            await reader.cancel();
        } catch {
            // read()で通知済みのストリームの失敗。
        } finally {
            reader.releaseLock();
        }
    }
}

/**
 * 中央ディレクトリーとヘッダーの検査を通った項目の非圧縮データを返す。
 * 展開中は検査済みの宣言サイズを超えた時点で中断し、展開結果のチェックサムが一致しない場合も拒否する。
 */
export async function extractSceneZipEntry(entry: SceneZipEntry): Promise<Uint8Array<ArrayBuffer>> {
    const result = entry.method === 8 ? await decompress(entry) : entry.compressed;
    if (crc32(result) !== entry.crc)
        throw new LocalSceneImportError("archiveCorrupt", "ZIP entry checksum mismatch.");
    return result;
}
