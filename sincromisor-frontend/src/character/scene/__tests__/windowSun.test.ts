import { expect, it } from "vitest";
import { resolveWindowEnvironment } from "../windowEnvironment";
import { windowSun } from "../windowSun";

it("夏と冬の正午は南から照らし、高度に応じて窓台と棚を照らし分ける", () => {
    const summer = windowSun(6, 12);
    const winter = windowSun(12, 12);
    expect(summer.altitude).toBeCloseTo(78, 0);
    expect(winter.altitude).toBeCloseTo(32, 0);
    expect(summer.plates.nearest).toBe("window-sun-high");
    expect(winter.plates.nearest).toBe("window-sun-low");
    expect(summer.incidence).toBe(1);
    expect(winter.incidence).toBe(1);
});

it("春の午前と午後は同じ高度でも壁に光が届く位置と人物を照らす方向が変わる", () => {
    const am = windowSun(3, 9);
    const pm = windowSun(3, 15);
    expect(am.altitude).toBeCloseTo(pm.altitude);
    expect(am.east).toBeGreaterThan(0);
    expect(pm.east).toBeCloseTo(-am.east);
    expect(am.plates.nearest).not.toBe(pm.plates.nearest);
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
