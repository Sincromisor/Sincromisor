import type { WindowArt } from "./packages/scenePackage";
import type { WindowEnvironment } from "./windowEnvironment";

type Pair = WindowArt["room"];
type Paint = { first: Pair; second: Pair; mix: number };

/** 通常の採光が既に2枚の中間なら、近い側へ寄せてから専用画へ移る。
 * 追加画像が現れる境界で日だまりが跳ばず、同時に合成する採光画も2枚までになる。
 */
function toPaintedRoom(solar: Paint, image: Pair, weight: number): Paint {
    const nearest = solar.mix < 0.5 ? solar.first : solar.second;
    const minority = Math.min(solar.mix, 1 - solar.mix);
    const boundary = minority / (1 + minority);
    if (weight < boundary) {
        const remaining = minority * (1 - weight / boundary);
        return { ...solar, mix: solar.mix < 0.5 ? remaining : 1 - remaining };
    }
    return { first: nearest, second: image, mix: (weight - boundary) / (1 - boundary) };
}

/** 太陽による採光と原画に焼き込んだ反射光を別々に天候で減衰させる。 */
function timedPaint(solar: Paint, env: WindowEnvironment) {
    const frames = env.cycle.art;
    const start = frames?.from.room;
    const end = frames?.to.room;
    const image = start ?? end;
    if (!frames || !image) return { paint: solar, opacity: env.direct };
    if (start && end)
        return { paint: { first: start, second: end, mix: frames.mix }, opacity: env.sun };
    const amount = start ? 1 - frames.mix : frames.mix;
    const opacity = env.direct * (1 - amount) + env.sun * amount;
    const weight = opacity === 0 ? 0 : (env.sun * amount) / opacity;
    return { paint: toPaintedRoom(solar, image, weight), opacity };
}

/** 通常品質の画像組と、軽量表示で使う1枚を同じ採光から選ぶ。残りの光は共通の拡散光。 */
export function windowRoomPaint(art: WindowArt, env: WindowEnvironment) {
    const { plates } = env;
    const first = art[plates.base];
    const { paint, opacity } = timedPaint(
        {
            first,
            second: plates.overlay ? art[plates.overlay] : first,
            mix: plates.overlay ? plates.mix : 0,
        },
        env,
    );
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

/** 月別の景色を下に残し、2時点の空が寄与するぶんだけ雲の層を描く。 */
export function windowSkyPaint(env: WindowEnvironment) {
    const frame = env.cycle.art;
    if (!frame) return;
    const a = frame.from.sky,
        b = frame.to.sky;
    const left = a ? 1 - frame.mix : 0,
        right = b ? frame.mix : 0,
        total = left + right;
    const base = left ? a : b;
    if (!total || !base) return;
    return {
        base,
        overlay: left && right && a !== b ? b : undefined,
        near: right > left && b ? b : base,
        mix: right / total,
        opacity: total * env.sun * 0.8,
    };
}
