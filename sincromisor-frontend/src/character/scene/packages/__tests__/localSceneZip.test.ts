import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLocalSceneZip } from "../localSceneZip";
import { sceneImageLimits } from "../sceneImageValidation";
import { sceneZipLimits } from "../sceneZipDirectory";
import { extractSceneZipEntry } from "../sceneZipExtract";
import { imageManifest, makeSceneZip, pixelPng } from "./fixtures/sceneZipFixture";

afterEach(() => vi.unstubAllGlobals());

function zip(entries: Parameters<typeof makeSceneZip>[0], deflate = true): Blob {
    return new Blob([new Uint8Array(makeSceneZip(entries, deflate))]);
}

describe("個人の背景ZIP", () => {
    it.each([false, true])("正常なZIPの定義と画像を読む（Deflate: %s）", async (deflate) => {
        const close = vi.fn();
        vi.stubGlobal(
            "createImageBitmap",
            vi.fn(async () => ({ width: 1, height: 1, close })),
        );
        const result = await readLocalSceneZip(
            zip(
                [
                    ["scene.json", imageManifest("garden")],
                    ["img.png", pixelPng],
                ],
                deflate,
            ),
        );
        expect(result.definition.id).toBe("garden");
        expect(result.assets["img.png"].type).toBe("image/png");
        expect(new Uint8Array(await result.assets["img.png"].arrayBuffer())).toEqual(
            new Uint8Array(pixelPng),
        );
        expect(close).toHaveBeenCalledOnce();
    });

    it("必須素材の欠落・不正画像・重複パス・領域外参照を拒否する", async () => {
        const manifest = imageManifest("garden");
        await expect(readLocalSceneZip(zip([["scene.json", manifest]]))).rejects.toThrow(
            "required image",
        );
        await expect(
            readLocalSceneZip(
                zip([
                    ["scene.json", manifest],
                    ["img.png", "not an image"],
                ]),
            ),
        ).rejects.toThrow("Invalid");
        await expect(
            readLocalSceneZip(
                zip([
                    ["scene.json", manifest],
                    ["img.png", pixelPng],
                    ["img.png", pixelPng],
                ]),
            ),
        ).rejects.toThrow("Invalid");
        await expect(
            readLocalSceneZip(zip([["scene.json", imageManifest("garden", "../img.png")]])),
        ).rejects.toThrow();
    });

    it("大き過ぎるZIP、項目数、展開後ファイルサイズを展開前に拒否する", async () => {
        const oversized = new Blob([new Uint8Array(sceneZipLimits.archive + 1)]);
        const reading = vi.spyOn(oversized, "arrayBuffer");
        await expect(readLocalSceneZip(oversized)).rejects.toThrow("size exceeded");
        expect(reading).not.toHaveBeenCalled();
        await expect(
            readLocalSceneZip(
                zip(
                    Array.from(
                        { length: sceneZipLimits.entries + 1 },
                        (_, i) => [`dir-${i}/`, ""] as const,
                    ),
                ),
            ),
        ).rejects.toThrow("limit exceeded");
        await expect(
            readLocalSceneZip(zip([["scene.json", "x".repeat(sceneZipLimits.manifest + 1)]])),
        ).rejects.toThrow("limit exceeded");
    });

    it("展開中にも宣言サイズを照合する", async () => {
        const source = new TextEncoder().encode("image data");
        await expect(
            extractSceneZipEntry({
                path: "img.png",
                compressed: new Uint8Array(deflateRawSync(source)),
                method: 8,
                size: 4,
                crc: crc32(source),
            }),
        ).rejects.toThrow("ZIP entry size exceeded");
    });

    it("寸法上限を超えたPNGをデコード前に拒否する", async () => {
        const width = sceneImageLimits.dimension + 1;
        const header = Buffer.alloc(13);
        header.writeUInt32BE(width);
        header.writeUInt32BE(1, 4);
        header[8] = 8;
        header[9] = 6;
        const chunk = (name: string, data: Buffer) => {
            const size = Buffer.alloc(4);
            size.writeUInt32BE(data.length);
            const body = Buffer.concat([Buffer.from(name), data]);
            const checksum = Buffer.alloc(4);
            checksum.writeUInt32BE(crc32(body));
            return Buffer.concat([size, body, checksum]);
        };
        const png = Buffer.concat([
            pixelPng.subarray(0, 8),
            chunk("IHDR", header),
            chunk("IDAT", deflateSync(Buffer.alloc(1 + width * 4))),
            chunk("IEND", Buffer.alloc(0)),
        ]);
        const decode = vi.fn();
        vi.stubGlobal("createImageBitmap", decode);
        await expect(
            readLocalSceneZip(
                zip([
                    ["scene.json", imageManifest("wide")],
                    ["img.png", png],
                ]),
            ),
        ).rejects.toThrow("dimensions exceeded");
        expect(decode).not.toHaveBeenCalled();
    });

    it("デコードの失敗を登録用データとして返さない", async () => {
        const error = new Error("decode failed");
        vi.stubGlobal(
            "createImageBitmap",
            vi.fn(async () => {
                throw error;
            }),
        );
        await expect(
            readLocalSceneZip(
                zip([
                    ["scene.json", imageManifest("garden")],
                    ["img.png", pixelPng],
                ]),
            ),
        ).rejects.toMatchObject({ code: "imageInvalid", cause: error });
    });
});
