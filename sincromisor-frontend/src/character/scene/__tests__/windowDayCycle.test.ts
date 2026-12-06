import { expect, it } from "vitest";
import windowManifest from "../../../../public/images/scenes/scene.json";
import { type DayPhase, packageAssets, parseScenePackage } from "../packages/scenePackage";
import { phaseWeight, resolveTimeAnchor, windowDayCycle } from "../windowDayCycle";
import { resolveWindowEnvironment } from "../windowEnvironment";
import { windowRoomPaint, windowSkyPaint } from "../windowPaint";
import { windowSun } from "../windowSun";

const settings = { windowMonth: 3, windowHour: "live", windowWeather: "sunny" } as const;
const sun = windowSun(3, 12);

it("区間重みはプラトー・前後フェード・日付またぎ区間を滑らかに計算する", () => {
    const nightPhase: DayPhase = {
        from: { kind: "clock", minute: 22 * 60 },
        to: { kind: "clock", minute: 4 * 60 },
        fadeIn: 60,
        fadeOut: 60,
    };
    expect(phaseWeight(nightPhase, 21 * 60, sun)).toBe(0);
    expect(phaseWeight(nightPhase, 21 * 60 + 30, sun)).toBeCloseTo(0.5);
    expect(phaseWeight(nightPhase, 0, sun)).toBe(1);
    expect(phaseWeight(nightPhase, 4 * 60 + 30, sun)).toBeCloseTo(0.5);
    expect(phaseWeight(nightPhase, 5 * 60, sun)).toBe(0);
});

it("太陽基準は月に追従し、相対補正は標準カーブへ重み付きで加算される", () => {
    const anchor = { kind: "sun", event: "sunrise", offset: -30 } as const;
    const summer = windowSun(6, 6);
    const winter = windowSun(12, 6);
    expect(resolveTimeAnchor(anchor, summer)).toBeLessThan(resolveTimeAnchor(anchor, winter));

    const phase: DayPhase = {
        from: { kind: "sun", event: "sunrise", offset: -15 },
        to: { kind: "sun", event: "sunrise", offset: 45 },
        fadeIn: 60,
        fadeOut: 60,
        brightnessOffset: 0.2,
        lampOffset: -0.1,
    };
    const base = windowDayCycle(summer.sunrise, summer);
    const boosted = windowDayCycle(summer.sunrise, summer, [phase]);
    expect(boosted.brightness).toBeCloseTo(base.brightness + 0.2);
    expect(boosted.lamp).toBeCloseTo(Math.max(0, base.lamp - 0.1));
});

it("朝夕は異なる室内画・空・人物の光になり、昼夜には採光原画と拡散光へ戻る", () => {
    const pkg = parseScenePackage(windowManifest);
    const art = pkg.art;
    if (art.kind !== "window") throw Error("窓辺の定義が必要");
    const env = (hour: number) =>
        resolveWindowEnvironment({ ...settings, windowHour: hour }, new Date(0), art.timeline);
    const dawn = env(6);
    const sunset = env(18);
    expect(windowRoomPaint(art, dawn).light).toContain("dawn-small");
    expect(windowRoomPaint(art, sunset).light).toContain("sunset-small");
    expect(windowSkyPaint(dawn)?.base).not.toBe(windowSkyPaint(sunset)?.base);
    expect(dawn.lighting.keyColor).not.toBe(sunset.lighting.keyColor);
    expect(windowSkyPaint(env(12))).toBeUndefined();
    expect(windowRoomPaint(art, env(0)).light).toBe(art.room.light);
    expect(packageAssets(pkg)).toContain("window-sunset-sky.webp");
});

it("日差しを省略した窓辺は拡散光のみで描画し、区間の室内画だけを必要に応じて重ねる", () => {
    const pkg = parseScenePackage({
        version: 1,
        id: "simple-window",
        label: "簡素な窓辺",
        art: {
            kind: "window",
            months: "view.webp",
            room: "room.webp",
            aspect: 1.6,
            anchor: 0.5,
            inset: [0.1, 0.5, 0.2, 0.1],
        },
    });
    if (pkg.art.kind !== "window") throw Error("窓辺の定義が必要");
    const noon = resolveWindowEnvironment({ ...settings, windowHour: 12 }, new Date(0));
    expect(windowRoomPaint(pkg.art, noon)).toEqual({
        base: undefined,
        overlay: undefined,
        mix: 0,
        opacity: 0,
        light: "room.webp",
    });
});

it("端末時計を5分に揃え、timelineのない窓辺も標準の薄明に追従する", () => {
    const at = (min: number) => resolveWindowEnvironment(settings, new Date(2026, 2, 15, 6, min));
    expect(at(4)).toEqual(at(0));
    expect(at(5).lighting.keyColor).not.toBe(at(4).lighting.keyColor);
    expect(at(5).hour).toBeCloseTo(6 + 5 / 60);
});
