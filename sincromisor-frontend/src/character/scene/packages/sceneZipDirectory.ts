// ZIPの中央ディレクトリーを先に検査し、展開するファイルの範囲とサイズを確定する。
// ZIP64、分割、暗号化は背景パッケージでは必要ないため扱わない。
import { LocalSceneImportError } from "./localSceneImportError";
import { assetPath } from "./scenePackage";

const MiB = 1024 * 1024;

/**
 * 個人ZIPの受入上限。entriesはディレクトリーも含む項目数、その他の値はバイト数。
 * 窓辺の全22素材を格納できる範囲で、入力ファイルと展開後の保持領域を制限する。
 * 変更する場合は作者向けの受入条件（scene-packages.md）も同期する。
 */
export const sceneZipLimits = {
    archive: 32 * MiB,
    entries: 64,
    total: 64 * MiB,
    file: 16 * MiB,
    manifest: 64 * 1024,
} as const;

/**
 * ZIPの中央ディレクトリーとローカルヘッダーを照合した1項目の情報。
 * pathはパッケージ直下からの相対パス、methodはZIPの圧縮方式（0: 非圧縮、8: Deflate）、
 * sizeは展開後のバイト数、compressedは展開前の入力バッファー上の範囲、crcは検査用のCRC-32。
 * 実際の展開サイズとチェックサムは展開処理で別途照合する。
 */
export interface SceneZipEntry {
    path: string;
    method: number;
    size: number;
    compressed: Uint8Array<ArrayBuffer>;
    crc: number;
}

function rejectZip(): never {
    throw new LocalSceneImportError("archiveFormat", "Invalid or unsupported scene ZIP.");
}

function rejectLimit(): never {
    throw new LocalSceneImportError("archiveLimit", "Scene ZIP size or entry limit exceeded.");
}

function findDirectory(view: DataView) {
    // ZIP末尾の22バイトの終端レコードには最大65535バイトのコメントが続く。
    // コメント途中にある同じ署名を終端と間違えないよう、宣言された末尾の位置も照合する。
    for (let end = view.byteLength - 22; end >= Math.max(0, view.byteLength - 65557); end--) {
        if (view.getUint32(end, true) !== 0x06054b50) continue;
        if (end + 22 + view.getUint16(end + 20, true) !== view.byteLength) continue;
        const count = view.getUint16(end + 10, true);
        const start = view.getUint32(end + 16, true);
        if (count > sceneZipLimits.entries) rejectLimit();
        if (
            view.getUint32(end + 4, true) !== 0 ||
            view.getUint16(end + 8, true) !== count ||
            start + view.getUint32(end + 12, true) !== end
        )
            rejectZip();
        return { start, end, count };
    }
    return rejectZip();
}

function validPath(path: string): boolean {
    return (
        path === "scene.json" ||
        assetPath.safeParse(path).success ||
        (path.length <= 240 && /^(?:[a-zA-Z0-9_-]+\/)+$/.test(path))
    );
}

function readEntry(view: DataView<ArrayBuffer>, cursor: number, directoryStart: number) {
    if (cursor + 46 > view.byteLength || view.getUint32(cursor, true) !== 0x02014b50) rejectZip();
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const pathLength = view.getUint16(cursor + 28, true);
    const next =
        cursor +
        46 +
        pathLength +
        view.getUint16(cursor + 30, true) +
        view.getUint16(cursor + 32, true);
    // 非圧縮・Deflateと、それらの圧縮レベル・データ記述子・UTF-8名のフラグだけを許可する。
    if (
        next > view.byteLength ||
        view.getUint16(cursor + 34, true) !== 0 ||
        (flags & ~0x080e) !== 0 ||
        (method !== 0 && method !== 8) ||
        (method === 0 && size !== compressedSize)
    )
        rejectZip();
    const pathBytes = new Uint8Array(view.buffer, cursor + 46, pathLength);
    const path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(pathBytes);
    if (!validPath(path)) rejectZip();
    if (size > (path === "scene.json" ? sceneZipLimits.manifest : sceneZipLimits.file))
        rejectLimit();
    const offset = view.getUint32(cursor + 42, true);
    const start = localDataStart(view, { offset, flags, method, pathBytes });
    if (start + compressedSize > directoryStart) rejectZip();
    // ZIPのデータ記述子を使う方式ではローカルヘッダーにサイズ・CRCが未記入の場合がある。
    // 記述子を使わない場合だけヘッダーの値と照合し、どちらの方式でも圧縮データの範囲と検査値は中央ディレクトリーの値を使う。
    if (
        !(flags & 8) &&
        (view.getUint32(offset + 14, true) !== crc ||
            view.getUint32(offset + 18, true) !== compressedSize ||
            view.getUint32(offset + 22, true) !== size)
    )
        rejectZip();
    const compressed = new Uint8Array(view.buffer, start, compressedSize);
    return {
        entry: { path, size, method, crc, compressed },
        next,
        offset,
        dataEnd: start + compressedSize,
    };
}

/** 中央ディレクトリーとローカルヘッダーのパス・形式を照合し、圧縮データの開始位置を得る。 */
function localDataStart(
    view: DataView,
    expected: {
        offset: number;
        flags: number;
        method: number;
        pathBytes: Uint8Array;
    },
): number {
    const { offset, flags, method, pathBytes } = expected;
    if (
        offset + 30 + pathBytes.length > view.byteLength ||
        view.getUint32(offset, true) !== 0x04034b50 ||
        view.getUint16(offset + 6, true) !== flags ||
        view.getUint16(offset + 8, true) !== method ||
        view.getUint16(offset + 26, true) !== pathBytes.length
    )
        rejectZip();
    const localPath = new Uint8Array(view.buffer, offset + 30, pathBytes.length);
    if (!localPath.every((byte, i) => byte === pathBytes[i])) rejectZip();
    return offset + 30 + pathBytes.length + view.getUint16(offset + 28, true);
}

/**
 * ZIP内の項目をパスから引ける一覧として返す。
 * 全項目の範囲、重複パス、宣言上の個別と合算サイズを展開前に検査する。
 * この段階でエラーになる入力は展開処理へ渡さない。
 */
export function readSceneZipDirectory(buffer: ArrayBuffer): Map<string, SceneZipEntry> {
    if (buffer.byteLength > sceneZipLimits.archive) rejectLimit();
    const view = new DataView(buffer);
    const { start, end, count } = findDirectory(view);
    const entries = new Map<string, SceneZipEntry>();
    const ranges: { start: number; end: number }[] = [];
    let cursor = start;
    let total = 0;
    for (let i = 0; i < count; i++) {
        if (cursor + 46 > end) rejectZip();
        const { entry, next, offset, dataEnd } = readEntry(view, cursor, start);
        total += entry.size;
        if (total > sceneZipLimits.total) rejectLimit();
        // 各項目が独立したローカルヘッダーとデータ範囲を持つことを確かめ、領域が重なる項目は拒否する。
        if (
            entries.has(entry.path) ||
            ranges.some((range) => offset < range.end && dataEnd > range.start)
        )
            rejectZip();
        if (entry.path.endsWith("/") && entry.size !== 0) rejectZip();
        entries.set(entry.path, entry);
        ranges.push({ start: offset, end: dataEnd });
        cursor = next;
    }
    if (cursor !== end) rejectZip();
    return entries;
}
