/**
 * 待機モーションや重心揺らぎに使う決定論的な 1D パーリン（勾配）ノイズと fBm 合成。
 *
 * 外部乱数や壁時計に依存しない純粋関数として実装し、仮想時刻テストでの再現性を保つ。
 * 後続の腕待機揺れ・発話ジェスチャーからも同じノイズ関数とチャンネル指定を再利用できる。
 */

/** 多オクターブ 1D ノイズ（fBm）合成の調整パラメータ。 */
export type OrganicNoiseOptions = {
    /** チャンネル間で波形パターンを分離するための整数シード。既定は `0`。 */
    seed?: number;
    /** 重ね合わせるオクターブ数（1〜8 に丸める）。既定は `3`。 */
    octaves?: number;
    /** オクターブごとの周波数倍率。既定は `2`。 */
    lacunarity?: number;
    /** オクターブごとの振幅減衰率。既定は `0.5`。 */
    gain?: number;
};

const DEFAULT_OCTAVES = 3;
const MAX_OCTAVES = 8;
const DEFAULT_LACUNARITY = 2;
const DEFAULT_GAIN = 0.5;
const OCTAVE_SEED_STRIDE = 101;
const CHANNEL_TIME_OFFSET = 17.31;
// 1D 勾配ノイズ（勾配 ∈ [-1, 1]）の理論極値は格子中点 f=0.5 での ±0.5 のため、2倍して [-1, 1] へ正規化する。
const GRADIENT_NORMALIZATION_SCALE = 2;

/**
 * 決定論的な 1D パーリン（勾配）ノイズを返す。
 *
 * Quintic fade（`6t^5 - 15t^4 + 10t^3`）を使うため、格子点での値・1階微分・2階微分が連続になる。
 * 非有限値が渡された場合は描画姿勢の破綻を避けるため `0` を返す。
 */
export function gradientNoise1D(x: number, seed = 0): number {
    if (!Number.isFinite(x) || !Number.isFinite(seed)) {
        return 0;
    }
    const baseCell = Math.floor(x);
    const localT = x - baseCell;
    const fade = quinticFade(localT);
    const seedInt = Math.trunc(seed);

    const startGradient = latticeGradient(baseCell, seedInt);
    const endGradient = latticeGradient(baseCell + 1, seedInt);
    const startDot = startGradient * localT;
    const endDot = endGradient * (localT - 1);
    const raw = startDot + fade * (endDot - startDot);
    return clampUnit(raw * GRADIENT_NORMALIZATION_SCALE);
}

/**
 * 複数オクターブの 1D 勾配ノイズを合成した fBm（fractional Brownian motion）を返す。
 *
 * オクターブごとにシードをずらし、格子点が重なって周期的に見える現象を抑える。
 * 出力は総振幅で正規化され、必ず `[-1, 1]` に収まる。
 */
export function fbmNoise1D(x: number, options: OrganicNoiseOptions = {}): number {
    if (!Number.isFinite(x)) {
        return 0;
    }
    const baseSeed = Number.isFinite(options.seed) ? Math.trunc(options.seed ?? 0) : 0;
    const rawOctaves = options.octaves ?? DEFAULT_OCTAVES;
    const octaves = Math.max(
        1,
        Math.min(MAX_OCTAVES, Number.isFinite(rawOctaves) ? Math.floor(rawOctaves) : 1),
    );
    const lacunarity =
        Number.isFinite(options.lacunarity) && (options.lacunarity ?? 0) > 0
            ? (options.lacunarity ?? DEFAULT_LACUNARITY)
            : DEFAULT_LACUNARITY;
    const gain =
        Number.isFinite(options.gain) && (options.gain ?? 0) > 0
            ? (options.gain ?? DEFAULT_GAIN)
            : DEFAULT_GAIN;

    let sum = 0;
    let amplitude = 1;
    let frequency = 1;
    let totalAmplitude = 0;

    for (let octave = 0; octave < octaves; octave += 1) {
        const octaveSeed = baseSeed + octave * OCTAVE_SEED_STRIDE;
        sum += gradientNoise1D(x * frequency, octaveSeed) * amplitude;
        totalAmplitude += amplitude;
        amplitude *= gain;
        frequency *= lacunarity;
    }
    if (totalAmplitude === 0) {
        return 0;
    }
    return clampUnit(sum / totalAmplitude);
}

/**
 * モーションの経過秒数と周波数・チャンネル番号から、独立した滑らかな揺らぎ `[-1, 1]` を取得する。
 *
 * チャンネルごとにシードと時間オフセットを分離するため、同じ周波数でも部位同士が完全同位相にならない。
 */
export function sampleMotionNoise(
    elapsedSeconds: number,
    frequencyHz: number,
    channel: number,
    octaves = DEFAULT_OCTAVES,
): number {
    if (!Number.isFinite(elapsedSeconds) || !Number.isFinite(frequencyHz)) {
        return 0;
    }
    const safeChannel = Number.isFinite(channel) ? Math.trunc(channel) : 0;
    return fbmNoise1D(elapsedSeconds * frequencyHz + safeChannel * CHANNEL_TIME_OFFSET, {
        seed: safeChannel,
        octaves,
    });
}

function quinticFade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

// 整数格子座標とシードを 32bit ビットミキシングし、[-1, 1] に分布する決定論的勾配を返す。
function latticeGradient(cell: number, seed: number): number {
    let hash = Math.imul(cell ^ seed, 0x27d4eb2d);
    hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    hash ^= hash >>> 16;
    // 符号なし 32bit 整数を [0, 1] へ写像し、[-1, 1] の勾配に変換する。
    return (hash >>> 0) / 0x7fffffff - 1;
}

function clampUnit(value: number): number {
    return Math.max(-1, Math.min(1, value));
}
