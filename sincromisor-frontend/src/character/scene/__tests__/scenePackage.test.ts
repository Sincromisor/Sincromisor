import { expect, it } from "vitest";
import { savedSceneId } from "../conversationScenes";
import { packageAssets, parseScenePackage } from "../packages/scenePackage";
import { packageKey, parsePackageKey } from "../packages/scenePackageKey";

const base = {
    version: 1,
    id: "garden",
    label: "庭",
    art: { kind: "image", image: "art/garden.webp" },
};

const windowBase = {
    kind: "window",
    months: "view.webp",
    room: "room.png",
    aspect: 1.7,
    anchor: 0.12,
    inset: [0, 0.7, 0.1, 0.05],
};

it("配布元を分け、最小構成の窓辺と省略記法を正規化して保持する", () => {
    const pkg = parseScenePackage(base);
    expect(packageAssets(pkg)).toEqual(["art/garden.webp"]);

    const minimal = parseScenePackage({ ...base, art: windowBase });
    if (minimal.art.kind !== "window") throw Error("窓辺の定義が必要");
    expect(minimal.art.months).toHaveLength(12);
    expect(minimal.art.room).toEqual({ rich: "room.png", light: "room.png" });
    expect(minimal.art.sunlight).toEqual([]);
    expect(packageAssets(minimal)).toEqual(["view.webp", "room.png"]);

    const rich = parseScenePackage({
        ...base,
        art: {
            ...windowBase,
            months: { default: "view.webp", "4": "sakura.webp", "12": "winter.webp" },
            sunlight: [
                { angle: 74, image: "sun-high.webp" },
                { angle: 32, image: { rich: "sun-low.webp", light: "sun-low-small.webp" } },
            ],
            rain: "rain.png",
            timeline: [
                {
                    from: "sunrise-15m",
                    to: "sunrise+45m",
                    fadeIn: 60,
                    fadeOut: 75,
                    room: "dawn.webp",
                    sky: "dawn-sky.webp",
                    brightnessOffset: 0.15,
                    lampOffset: -0.1,
                },
                {
                    from: "22:00",
                    to: "04:00",
                    keyColor: "#ffddbb",
                },
            ],
        },
    });
    if (rich.art.kind !== "window") throw Error("窓辺の定義が必要");
    expect(rich.art.months[3]).toBe("sakura.webp");
    expect(rich.art.months[11]).toBe("winter.webp");
    expect(rich.art.months[0]).toBe("view.webp");
    expect(rich.art.sunlight.map((stop) => stop.angle)).toEqual([32, 74]);
    expect(rich.art.timeline?.[0].from).toEqual({ kind: "sun", event: "sunrise", offset: -15 });
    expect(rich.art.timeline?.[1].from).toEqual({ kind: "clock", minute: 22 * 60 });
    expect(packageAssets(rich)).toContain("sakura.webp");
    expect(packageAssets(rich)).toContain("sun-low-small.webp");
    expect(packageAssets(rich)).toContain("dawn-sky.webp");
});

it("未対応版、旧形式、不正な画像参照・時刻・重複角度を拒否する", () => {
    for (const image of [
        "../x.png",
        "/x.webp",
        "https://a/x.png",
        "%2e/x.png",
        "a.svg",
        "a\\b.png",
    ]) {
        expect(() => parseScenePackage({ ...base, art: { kind: "image", image } })).toThrow();
    }
    expect(() => parseScenePackage({ ...base, version: 2 })).toThrow();
    expect(() => parseScenePackage({ ...base, script: "x" })).toThrow();
    expect(() =>
        parseScenePackage({
            ...base,
            art: { ...windowBase, low: "room.png" },
        }),
    ).toThrow();
    expect(() =>
        parseScenePackage({
            ...base,
            art: {
                ...windowBase,
                sunlight: [
                    { angle: 48, image: "a.webp" },
                    { angle: 48, image: "b.webp" },
                ],
            },
        }),
    ).toThrow();
    for (const badTime of ["24:00", "6:00", "sunrise+721m", "noon", "sunrise+15"]) {
        expect(() =>
            parseScenePackage({
                ...base,
                art: { ...windowBase, timeline: [{ from: badTime, to: "12:00" }] },
            }),
        ).toThrow();
    }
});

it("一覧の取得前も登録元と64文字までのIDを復元し、不正な保存値は室内に戻す", () => {
    const id = "a".repeat(64);
    for (const source of ["local", "catalog"] as const) {
        const key = packageKey(source, id);
        expect(parsePackageKey(key)).toEqual({ source, id });
        expect(savedSceneId(key)).toBe(`${source}:${id}`);
    }
    expect(savedSceneId("window")).toBe("window");
    for (const value of [
        null,
        "local:",
        "other:garden",
        "catalog:a:b",
        "local:-a",
        `local:${id}a`,
    ]) {
        expect(parsePackageKey(value)).toBeUndefined();
        expect(savedSceneId(value)).toBe("room");
    }
});
