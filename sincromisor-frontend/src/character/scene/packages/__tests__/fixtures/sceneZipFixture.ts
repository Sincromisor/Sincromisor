import { crc32, deflateRawSync } from "node:zlib";

/** テスト用の小さいZIPを通常のローカルヘッダー、中央ディレクトリー、終端で組み立てる。 */
export function makeSceneZip(
    entries: readonly (readonly [string, Uint8Array | string])[],
    deflate = true,
): Buffer {
    const local: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    for (const [path, data] of entries) {
        const source = Buffer.from(
            typeof data === "string" ? new TextEncoder().encode(data) : data,
        );
        const name = Buffer.from(path);
        const payload = deflate ? deflateRawSync(source) : source;
        const crc = crc32(source);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(deflate ? 8 : 0, 8);
        header.writeUInt32LE(crc, 14);
        header.writeUInt32LE(payload.length, 18);
        header.writeUInt32LE(source.length, 22);
        header.writeUInt16LE(name.length, 26);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        header.copy(central, 6, 4, 28);
        central.writeUInt32LE(offset, 42);
        local.push(header, name, payload);
        directory.push(central, name);
        offset += header.length + name.length + payload.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(
        directory.reduce((sum, part) => sum + part.length, 0),
        12,
    );
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, ...directory, end]);
}

export const pixelPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "base64",
);

export function imageManifest(id: string, path = "img.png"): string {
    return JSON.stringify({ version: 1, id, label: id, art: { kind: "image", image: path } });
}
