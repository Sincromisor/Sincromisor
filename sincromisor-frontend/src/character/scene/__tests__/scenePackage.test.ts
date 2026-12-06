import { expect, it } from "vitest";
import { packageAssets, packageKey, parseScenePackage } from "../packages/scenePackage";

const base = {
    version: 1,
    id: "garden",
    label: "庭",
    art: { kind: "image", image: "art/garden.webp" },
};
it("配布元を分け、素材は相対参照のまま保持する", () => {
    const pkg = parseScenePackage(base);
    expect(packageKey("local", pkg)).not.toEqual(packageKey("catalog", pkg));
    expect(packageAssets(pkg)).toEqual(["art/garden.webp"]);
    const pair = { rich: "room.png", light: "room.png" };
    const window = parseScenePackage({
        ...base,
        art: {
            kind: "window",
            months: Array(12).fill("view.webp"),
            room: pair,
            low: pair,
            middle: pair,
            high: pair,
            rain: "rain.png",
            snow: "snow.png",
            aspect: 1.7,
            anchor: 0.12,
            inset: [0, 0.7, 0.1, 0.05],
        },
    });
    expect(packageAssets(window)).toHaveLength(4);
});
it("未対応版、スクリプト、不正な画像参照を拒否する", () => {
    for (const image of [
        "../x.png",
        "/x.webp",
        "https://a/x.png",
        "%2e/x.png",
        "a.svg",
        "a\\b.png",
    ])
        expect(() => parseScenePackage({ ...base, art: { kind: "image", image } })).toThrow();
    expect(() => parseScenePackage({ ...base, version: 3 })).toThrow();
    expect(() => parseScenePackage({ ...base, script: "x" })).toThrow();
});
