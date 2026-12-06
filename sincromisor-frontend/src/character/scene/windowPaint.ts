import type { ImagePair, SunlightStop, WindowArt } from "./packages/scenePackage";
import type { WindowEnvironment } from "./windowEnvironment";

type Paint = { readonly first: ImagePair; readonly second: ImagePair; readonly mix: number };

/**
 * 太陽の投影角から、角度昇順に並んだ日差し素材のうち挟み込む2枚と混合比を選ぶ。
 * 日差し素材が未定義ならundefinedを返し、1枚だけなら角度によらずその1枚を使う。
 */
export function resolveSunlightPaint(
    stops: readonly SunlightStop[],
    projectedAngle: number,
): Paint | undefined {
    if (stops.length === 0) return undefined;
    const firstStop = stops[0];
    if (stops.length === 1 || projectedAngle <= firstStop.angle) {
        return { first: firstStop.image, second: firstStop.image, mix: 0 };
    }
    const lastStop = stops[stops.length - 1];
    if (projectedAngle >= lastStop.angle) {
        return { first: lastStop.image, second: lastStop.image, mix: 0 };
    }
    for (let i = 0; i < stops.length - 1; i++) {
        const lower = stops[i];
        const upper = stops[i + 1];
        if (projectedAngle <= upper.angle) {
            const span = upper.angle - lower.angle;
            const mix = span <= 0 ? 0 : (projectedAngle - lower.angle) / span;
            return { first: lower.image, second: upper.image, mix };
        }
    }
    return { first: lastStop.image, second: lastStop.image, mix: 0 };
}

/**
 * 通常の採光が既に2枚の中間なら、近い側へ寄せてから時間帯専用画へ移る。
 * 追加画像が現れる境界で日だまりが跳ばず、同時に合成する採光画も2枚までに抑える。
 */
function toPaintedRoom(solar: Paint, image: ImagePair, weight: number): Paint {
    const nearest = solar.mix < 0.5 ? solar.first : solar.second;
    const minority = Math.min(solar.mix, 1 - solar.mix);
    const boundary = minority / (1 + minority);
    if (weight < boundary) {
        const remaining = minority * (1 - weight / boundary);
        return { ...solar, mix: solar.mix < 0.5 ? remaining : 1 - remaining };
    }
    return { first: nearest, second: image, mix: (weight - boundary) / (1 - boundary) };
}

type WeightedLayer<T> = { readonly item: T; readonly weight: number };

/** 複数区間が重なる場合は後ろ優先で上位2層を選び、合計寄与と2層間の混合比を返す。 */
function mergeTopTwoLayers<T>(layers: readonly WeightedLayer<T>[]) {
    const top = layers[layers.length - 1];
    if (layers.length === 1) {
        return { first: top.item, second: top.item, mix: 0, total: top.weight };
    }
    const prev = layers[layers.length - 2];
    const prevContribution = prev.weight * (1 - top.weight);
    const total = top.weight + prevContribution;
    const mix = total === 0 ? 0 : top.weight / total;
    return { first: prev.item, second: top.item, mix, total };
}

/** 太陽による採光と時間帯区間の室内画を合成し、天候ごとの減衰を適用する。 */
function timedRoomPaint(solar: Paint | undefined, env: WindowEnvironment) {
    const roomLayers: WeightedLayer<ImagePair>[] = [];
    for (const { phase, weight } of env.cycle.active) {
        if (phase.room) roomLayers.push({ item: phase.room, weight });
    }
    if (roomLayers.length === 0) {
        return solar ? { paint: solar, opacity: env.direct } : undefined;
    }
    const merged = mergeTopTwoLayers(roomLayers);
    if (!solar) {
        return {
            paint: { first: merged.first, second: merged.second, mix: merged.mix },
            opacity: env.sun * merged.total,
        };
    }
    if (roomLayers.length >= 2) {
        return {
            paint: { first: merged.first, second: merged.second, mix: merged.mix },
            opacity: env.direct * (1 - merged.total) + env.sun * merged.total,
        };
    }
    const amount = merged.total;
    const opacity = env.direct * (1 - amount) + env.sun * amount;
    const weight = opacity === 0 ? 0 : (env.sun * amount) / opacity;
    return { paint: toPaintedRoom(solar, merged.first, weight), opacity };
}

/** 通常品質の画像組と、軽量表示で使う1枚を同じ採光から選ぶ。残りの光は共通の拡散光。 */
export function windowRoomPaint(art: WindowArt, env: WindowEnvironment) {
    const solar = resolveSunlightPaint(art.sunlight, env.sunPosition.projectedAngle);
    const resolved = timedRoomPaint(solar, env);
    if (!resolved) {
        return {
            base: undefined,
            overlay: undefined,
            mix: 0,
            opacity: 0,
            light: art.room.light,
        };
    }
    const { paint, opacity } = resolved;
    const nearest = paint.mix < 0.5 ? paint.first : paint.second;
    return {
        base: paint.mix >= 1 ? paint.second.rich : paint.first.rich,
        overlay:
            paint.mix > 0 && paint.mix < 1 && paint.first.rich !== paint.second.rich
                ? paint.second.rich
                : undefined,
        mix: paint.mix,
        opacity,
        light: opacity >= 0.45 ? nearest.light : art.room.light,
    };
}

/** 月別の景色を下に残し、作用中の区間が指定する空の画像を重ねる。 */
export function windowSkyPaint(env: WindowEnvironment) {
    const skyLayers: WeightedLayer<string>[] = [];
    for (const { phase, weight } of env.cycle.active) {
        if (phase.sky) skyLayers.push({ item: phase.sky, weight });
    }
    if (skyLayers.length === 0) return undefined;
    const merged = mergeTopTwoLayers(skyLayers);
    return {
        base: merged.mix >= 1 ? merged.second : merged.first,
        overlay:
            merged.mix > 0 && merged.mix < 1 && merged.first !== merged.second
                ? merged.second
                : undefined,
        near: merged.mix >= 0.5 ? merged.second : merged.first,
        mix: merged.mix,
        opacity: merged.total * env.sun * 0.8,
    };
}
