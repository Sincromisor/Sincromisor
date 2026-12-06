// ZIPの中央ディレクトリーを先に検査し、展開するファイルの範囲とサイズを確定する。
// ZIP64、分割、暗号化は背景パッケージでは必要ないため扱わない。
import { LocalSceneImportError } from "./localSceneImportError";
import { assetPath } from "./scenePackage";

const MiB = 1024 * 1024;

/** 個人ZIPの受入上限。窓辺の全22素材を含めても余裕を確保する。 */
export const sceneZipLimits = {
    archive: 32 * MiB,
    entries: 64,
    total: 64 * MiB,
    file: 16 * MiB,
    manifest: 64 * 1024,
} as const;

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
    // ZIP末尾のコメントを含めて中央ディレクトリーの終端を探す。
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
    // データ記述子を使うZIPでも、圧縮データ自体は中央ディレクトリーで確定した長さだけを読む。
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

/** 全エントリーの範囲、重複パス、個別と合算サイズを展開前に検査する。 */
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
