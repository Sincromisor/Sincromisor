import type { TimeAnchor } from "./packages/scenePackage";

const MINUTES_PER_DAY = 1440;
const wrap = (minute: number) => ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 日の出・日没の太陽時（0時からの分数）。 */
export type SunEvents = {
    readonly sunrise: number;
    readonly sunset: number;
};

/** 区間指定の最小契約。画像層だけでなく将来のシェーダー演出でも共通利用できる。 */
export type DayTimeRange = {
    readonly from: TimeAnchor;
    readonly to: TimeAnchor;
    readonly fadeIn: number;
    readonly fadeOut: number;
};

/** 環境照明（色・明るさ・室内灯）を上書きまたは相対補正する区間定義。 */
export type DayEnvironmentPhase = DayTimeRange & {
    readonly skyColor?: string;
    readonly keyColor?: string;
    readonly brightnessOffset?: number;
    readonly lampOffset?: number;
};

/** 現在時刻に作用している区間と、その寄与重み（0超〜1）。 */
export type ActiveDayPhase<T extends DayTimeRange> = {
    readonly phase: T;
    readonly weight: number;
};

/** 時刻アンカーをその月の0時からの分数（0〜1439）へ写す。 */
export function resolveTimeAnchor(anchor: TimeAnchor, sun: SunEvents): number {
    if (anchor.kind === "clock") return anchor.minute;
    return wrap(sun[anchor.event] + anchor.offset);
}

/**
 * 指定時刻における区間の寄与重み（0〜1）を返す。
 * from〜toの区間内（日付またぎを含む）は1とし、前後のfadeIn/fadeOut分で線形に遷移させる。
 */
export function phaseWeight(phase: DayTimeRange, minute: number, sun: SunEvents): number {
    const start = resolveTimeAnchor(phase.from, sun);
    const end = resolveTimeAnchor(phase.to, sun);
    const span = wrap(end - start);
    const sinceStart = wrap(minute - start);
    if (sinceStart <= span) return 1;
    const afterEnd = wrap(minute - end);
    const fadeOutWeight =
        phase.fadeOut > 0 && afterEnd < phase.fadeOut ? 1 - afterEnd / phase.fadeOut : 0;
    const beforeStart = wrap(start - minute);
    const fadeInWeight =
        phase.fadeIn > 0 && beforeStart < phase.fadeIn ? 1 - beforeStart / phase.fadeIn : 0;
    return Math.max(fadeInWeight, fadeOutWeight);
}

const NIGHT_PALETTE = { sky: 0x62759a, key: 0xffdbaf, tint: 0.12 };
const NOON_PALETTE = { sky: 0xe1eeff, key: 0xffead1, tint: 0 };

/** 朝は青紫から淡い桃色、夕方は琥珀から薄紫へ移る。直射の有無とは独立した標準の空の光。 */
const DEFAULT_PALETTE = [
    { event: "sunrise", offset: -85, ...NIGHT_PALETTE },
    { event: "sunrise", offset: -30, sky: 0x94a4ce, key: 0xd9dff2, tint: 0.33 },
    { event: "sunrise", offset: 15, sky: 0xf7c9ba, key: 0xffdec7, tint: 0.29 },
    { event: "sunrise", offset: 115, ...NOON_PALETTE },
    { event: "sunset", offset: -115, ...NOON_PALETTE },
    { event: "sunset", offset: -15, sky: 0xf69c77, key: 0xffb483, tint: 0.44 },
    { event: "sunset", offset: 25, sky: 0xae839f, key: 0xe6b5af, tint: 0.4 },
    { event: "sunset", offset: 85, ...NIGHT_PALETTE },
] as const;

function paletteInterval(minute: number, sun: SunEvents) {
    let from: (typeof DEFAULT_PALETTE)[number] = DEFAULT_PALETTE[0];
    let to: (typeof DEFAULT_PALETTE)[number] = DEFAULT_PALETTE[0];
    let elapsed = Infinity;
    let remaining = Infinity;
    for (const stop of DEFAULT_PALETTE) {
        const position = wrap(sun[stop.event] + stop.offset);
        const past = wrap(minute - position);
        const future = wrap(position - minute);
        if (past <= elapsed) {
            from = stop;
            elapsed = past;
        }
        if (future <= remaining) {
            to = stop;
            remaining = future;
        }
    }
    return { from, to, mix: from === to ? 0 : elapsed / (elapsed + remaining) };
}

/** RGBの各成分を線形補間し、背景の色とThree.jsへの入力を同じ色空間で決める。 */
export function mixColor(a: number, b: number, t: number): number {
    const channel = (shift: number) =>
        Math.round(lerp((a >> shift) & 255, (b >> shift) & 255, t)) << shift;
    return channel(16) | channel(8) | channel(0);
}

const parseHexColor = (hex: string) => Number.parseInt(hex.slice(1), 16);

/**
 * 標準の薄明パレットと明るさ・室内灯カーブを基準に、区間指定の上書き・相対補正を合成する。
 * 複数の区間が重なった場合、色は配列の後ろを優先して重ね、明るさ・室内灯の相対補正は重み付きで合算する。
 */
export function windowDayCycle<T extends DayEnvironmentPhase>(
    minute: number,
    sun: SunEvents & { readonly daylight: number },
    phases?: readonly T[],
) {
    const base = paletteInterval(minute, sun);
    let sky = mixColor(base.from.sky, base.to.sky, base.mix);
    let key = mixColor(base.from.key, base.to.key, base.mix);
    let tint = lerp(base.from.tint, base.to.tint, base.mix);
    const baseBrightness = 0.55 + 0.45 * sun.daylight;
    const baseLamp = 0.35 * (1 - sun.daylight);

    const active: ActiveDayPhase<T>[] = [];
    let brightnessDelta = 0;
    let lampDelta = 0;
    for (const phase of phases ?? []) {
        const weight = phaseWeight(phase, minute, sun);
        if (weight <= 0) continue;
        active.push({ phase, weight });
        if (phase.skyColor) {
            sky = mixColor(sky, parseHexColor(phase.skyColor), weight);
            tint = lerp(tint, 0.4, weight);
        }
        if (phase.keyColor) {
            key = mixColor(key, parseHexColor(phase.keyColor), weight);
        }
        if (phase.brightnessOffset !== undefined) {
            brightnessDelta += phase.brightnessOffset * weight;
        }
        if (phase.lampOffset !== undefined) {
            lampDelta += phase.lampOffset * weight;
        }
    }

    return {
        sky,
        key,
        tint,
        brightness: clamp(baseBrightness + brightnessDelta, 0, 2),
        lamp: clamp(baseLamp + lampDelta, 0, 1),
        active,
    };
}
