import { expect, it } from "vitest";
import windowManifest from "../../../../public/images/scenes/scene.json";
import { type DayFrame, packageAssets, parseScenePackage } from "../packages/scenePackage";
import { dayInterval, windowDayCycle } from "../windowDayCycle";
import { resolveWindowEnvironment } from "../windowEnvironment";
import { windowRoomPaint, windowSkyPaint } from "../windowPaint";
import { windowSun } from "../windowSun";

const settings = { windowMonth: 3, windowHour: "live", windowWeather: "sunny" } as const;
const sun = windowSun(3, 12);
it("24個の時計基準を通り、23時から翌日の0時へ画像と数値を補間する", () => {
    const frames = Array.from({ length: 24 }, (_, i) => ({
        at: i * 60,
        lamp: i / 24,
        sky: `sky-${i}.webp`,
    }));
    for (let hour = 0; hour < 24; hour++)
        expect(dayInterval(frames, hour * 60, sun).from).toBe(frames[hour]);
    const cycle = windowDayCycle(23 * 60 + 30, sun, frames);
    expect(cycle.art).toMatchObject({ from: frames[23], to: frames[0], mix: 0.5 });
    expect(cycle.lamp).toBeCloseTo(23 / 48);
});
it("太陽基準は月に追従し、時刻指定と重なった点は後の定義を使う", () => {
    const key: DayFrame = { at: { event: "sunrise", offset: -30 } };
    const summer = windowSun(6, 6),
        winter = windowSun(12, 6);
    expect(summer.sunrise).toBeLessThan(winter.sunrise);
    expect(summer.sunset).toBeGreaterThan(winter.sunset);
    for (const pos of [summer, winter])
        expect(dayInterval([{ at: 0 }, key], pos.sunrise - 30, pos).from).toBe(key);
    expect(
        dayInterval(
            [
                { at: 0, lamp: 0 },
                { at: 0, lamp: 1 },
            ],
            0,
            sun,
        ).from.lamp,
    ).toBe(1);
});
it("朝夕は異なる室内画・空・人物の光になり、昼夜には採光原画と拡散光へ戻る", () => {
    const pkg = parseScenePackage(windowManifest);
    const art = pkg.art;
    if (art.kind !== "window") throw Error("窓辺の定義が必要");
    const env = (hour: number) =>
        resolveWindowEnvironment({ ...settings, windowHour: hour }, new Date(0), art.timeline);
    const dawn = env(6),
        sunset = env(18);
    expect(windowRoomPaint(art, dawn).light).toContain("dawn-small");
    expect(windowRoomPaint(art, sunset).light).toContain("sunset-small");
    expect(windowSkyPaint(dawn)?.base).not.toBe(windowSkyPaint(sunset)?.base);
    expect(dawn.lighting.keyColor).not.toBe(sunset.lighting.keyColor);
    expect(windowSkyPaint(env(12))).toBeUndefined();
    expect(windowRoomPaint(art, env(0)).light).toBe(art.room.light);
    expect(packageAssets(pkg)).toContain("window-sunset-sky.webp");
    expect(() => parseScenePackage({ ...pkg, version: 1 })).toThrow();
    expect(() =>
        parseScenePackage({ ...pkg, art: { ...art, timeline: [{ at: 60, sky: "../a.png" }] } }),
    ).toThrow();
});
it("端末時計を5分に揃え、版1の背景・照明も薄明の変化に追従する", () => {
    const at = (min: number) => resolveWindowEnvironment(settings, new Date(2026, 2, 15, 6, min));
    expect(at(4)).toEqual(at(0));
    expect(at(5).lighting.keyColor).not.toBe(at(4).lighting.keyColor);
    expect(at(5).hour).toBeCloseTo(6 + 5 / 60);
});
