import { expect, it } from "vitest";
import type { SunlightStop } from "../packages/scenePackage";
import { resolveWindowEnvironment } from "../windowEnvironment";
import { resolveSunlightPaint } from "../windowPaint";
import { windowSun } from "../windowSun";

const defaultStops: SunlightStop[] = [
    { angle: 32, image: { rich: "low.webp", light: "low.webp" } },
    { angle: 48, image: { rich: "middle.webp", light: "middle.webp" } },
    { angle: 74, image: { rich: "high.webp", light: "high.webp" } },
];

it("夏と冬の正午は南から照らし、投影角に応じて低い日差しと高い日差しを選ぶ", () => {
    const summer = windowSun(6, 12);
    const winter = windowSun(12, 12);
    expect(summer.altitude).toBeCloseTo(78, 0);
    expect(winter.altitude).toBeCloseTo(32, 0);
    expect(resolveSunlightPaint(defaultStops, summer.projectedAngle)?.first.rich).toBe("high.webp");
    expect(resolveSunlightPaint(defaultStops, winter.projectedAngle)?.first.rich).toBe("low.webp");
    expect(summer.incidence).toBe(1);
    expect(winter.incidence).toBe(1);
});

it("春の午前と午後は同じ高度でも壁への投影角と人物を照らす方向が変わる", () => {
    const am = windowSun(3, 9);
    const pm = windowSun(3, 15);
    expect(am.altitude).toBeCloseTo(pm.altitude);
    expect(am.east).toBeGreaterThan(0);
    expect(pm.east).toBeCloseTo(-am.east);
    expect(am.projectedAngle).not.toBeCloseTo(pm.projectedAngle);
    const time = new Date(2026, 2, 15, 9);
    const settings = { windowMonth: "live", windowHour: "live", windowWeather: "sunny" } as const;
    const morning = resolveWindowEnvironment(settings, time);
    const afternoon = resolveWindowEnvironment({ ...settings, windowHour: 15 }, time);
    expect(morning.lighting.direction[2]).toBeLessThan(afternoon.lighting.direction[2]);
});

it("夏の朝は窓の背後から空が明るくなり、夜は空も直射光も暗くなる", () => {
    const early = windowSun(6, 6);
    expect(early.daylight).toBeGreaterThan(0.5);
    expect(early.incidence).toBe(0);
    expect(windowSun(6, 0)).toMatchObject({ daylight: 0, incidence: 0 });
});

it("雨の正午は昼の明るさを保ち、直射光を消す", () => {
    const rain = resolveWindowEnvironment(
        { windowMonth: 6, windowHour: 12, windowWeather: "rain" },
        new Date(0),
    );
    expect(rain).toMatchObject({ daylight: 1, direct: 0 });
});
