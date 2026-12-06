import type { DayFrame } from "./packages/scenePackage";

const day = 1440;
const wrap = (minute: number) => ((minute % day) + day) % day;
type SunEvents = { sunrise: number; sunset: number };

/** 月ごとに太陽基準を時計の分へ写してから、日付をまたぐ前後の2点を選ぶ。
 * 同じ時刻になる指定は後に書いたものを使う。画像も照明もこの混合比を共有する。
 */
export function dayInterval<T extends Pick<DayFrame, "at">>(
    frames: readonly T[],
    minute: number,
    sun: SunEvents,
) {
    let from = frames[0],
        to = frames[0],
        elapsed = Infinity,
        remaining = Infinity;
    for (const frame of frames) {
        const at = frame.at;
        const position = typeof at === "number" ? at : sun[at.event] + at.offset;
        const past = wrap(minute - position),
            future = wrap(position - minute);
        if (past <= elapsed) {
            from = frame;
            elapsed = past;
        }
        if (future <= remaining) {
            to = frame;
            remaining = future;
        }
    }
    return { from, to, mix: from === to ? 0 : elapsed / (elapsed + remaining) };
}

const night = { sky: 0x62759a, key: 0xffdbaf, tint: 0.12 };
const noon = { sky: 0xe1eeff, key: 0xffead1, tint: 0 };
/** 朝は青紫から淡い桃色、夕方は琥珀から薄紫へ移る。直射の有無とは独立した空の光。 */
const palette = [
    { at: { event: "sunrise", offset: -85 }, ...night },
    { at: { event: "sunrise", offset: -30 }, sky: 0x94a4ce, key: 0xd9dff2, tint: 0.33 },
    { at: { event: "sunrise", offset: 15 }, sky: 0xf7c9ba, key: 0xffdec7, tint: 0.29 },
    { at: { event: "sunrise", offset: 115 }, ...noon },
    { at: { event: "sunset", offset: -115 }, ...noon },
    { at: { event: "sunset", offset: -15 }, sky: 0xf69c77, key: 0xffb483, tint: 0.44 },
    { at: { event: "sunset", offset: 25 }, sky: 0xae839f, key: 0xe6b5af, tint: 0.4 },
    { at: { event: "sunset", offset: 85 }, ...night },
] as const;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** RGBの各成分を補間し、背景の色とThree.jsへの入力を同じ色空間で決める。 */
export function mixColor(a: number, b: number, t: number) {
    const channel = (shift: number) =>
        Math.round(lerp((a >> shift) & 255, (b >> shift) & 255, t)) << shift;
    return channel(16) | channel(8) | channel(0);
}

const frameColor = (hex: string | undefined, fallback: number) =>
    hex ? Number.parseInt(hex.slice(1), 16) : fallback;

/** 画像のない版1にも標準の薄明を与え、作者が指定した項目だけを各時点で上書きする。 */
export function windowDayCycle(
    minute: number,
    sun: SunEvents & { daylight: number },
    frames?: DayFrame[],
) {
    const phase = dayInterval(palette, minute, sun);
    const sky = mixColor(phase.from.sky, phase.to.sky, phase.mix);
    const key = mixColor(phase.from.key, phase.to.key, phase.mix);
    const tint = lerp(phase.from.tint, phase.to.tint, phase.mix);
    const brightness = 0.55 + 0.45 * sun.daylight;
    const lamp = 0.35 * (1 - sun.daylight);
    if (!frames?.length) return { sky, key, tint, brightness, lamp, art: undefined };
    const art = dayInterval(frames, minute, sun);
    const { from, to, mix } = art;
    return {
        sky: mixColor(frameColor(from.skyColor, sky), frameColor(to.skyColor, sky), mix),
        key: mixColor(frameColor(from.keyColor, key), frameColor(to.keyColor, key), mix),
        tint: lerp(from.skyColor ? 0.4 : tint, to.skyColor ? 0.4 : tint, mix),
        brightness: lerp(from.brightness ?? brightness, to.brightness ?? brightness, mix),
        lamp: lerp(from.lamp ?? lamp, to.lamp ?? lamp, mix),
        art,
    };
}
