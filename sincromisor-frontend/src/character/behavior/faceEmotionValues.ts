/**
 * VRM 標準の感情プリセット名と、中立状態 `neutral` を合わせた種別。
 * 汎用 VRM での互換性を保つため、モデル固有のモーフ名ではなく標準名だけを扱う。
 */
export type EmotionPreset = "neutral" | "relaxed" | "happy" | "sad" | "angry" | "surprised";

/** 独立したエンベロープ軌道を保持してブレンド制御する感情プリセット名。 */
export type AnimatedEmotionPreset = Exclude<EmotionPreset, "neutral">;

/** 制御対象の感情プリセット一覧。 */
export const ANIMATED_EMOTION_PRESETS: readonly AnimatedEmotionPreset[] = [
    "relaxed",
    "happy",
    "sad",
    "angry",
    "surprised",
] as const;

/** `chat` モードの待機時に適用する控えめなベース表情（`relaxed`）の重み。 */
export const CHAT_BASE_RELAXED_WEIGHT = 0.06;

/**
 * 他感情がこの重みに達すると、待機用ベース表情 `relaxed` の加算を完全に抑えるしきい値。
 * 感情が薄れて戻る途中では、この値未満になった段階からベース表情へ滑らかに復帰する。
 */
export const CHAT_BASE_SUPPRESS_THRESHOLD = 0.25;

/** オーバーシュート付きの立ち上がり区間（0〜1）で頂点に達する進行位置。 */
export const EMOTION_OVERSHOOT_PEAK_PROGRESS = 0.55;

/** リリース減衰（ease-out）の指数。2 より大きくすることで末尾に柔らかい余韻を残す。 */
export const EMOTION_RELEASE_EASE_POWER = 2.2;

/** 感情コードに対応するエンベロープ仕様。時間はすべてミリ秒、強度は 0〜1。 */
export type EmotionEnvelopeSpec = {
    readonly preset: AnimatedEmotionPreset;
    readonly intensity: number;
    readonly attackMs: number;
    readonly holdMs: number;
    readonly releaseMs: number;
    /** 立ち上がり頂点の倍率。1.0 を超える値でホールド強度をわずかに超える反動を与える。 */
    readonly overshootMultiplier: number;
};

/**
 * 本文の `expression_code`（先頭 `^N`）と VRM 標準表情のエンベロープ対応表。
 * 立ち上がりを短く、戻りを長めにした非対称カーブで切替の硬さを抑え、
 * リアクション系の `happy` と `surprised` には小さなオーバーシュートを付ける。
 */
const EMOTION_ENVELOPE_BY_CODE: ReadonlyMap<number, EmotionEnvelopeSpec> = new Map([
    [
        1,
        {
            preset: "relaxed",
            intensity: 0.28,
            attackMs: 160,
            holdMs: 2200,
            releaseMs: 800,
            overshootMultiplier: 1.0,
        },
    ],
    [
        2,
        {
            preset: "sad",
            intensity: 0.32,
            attackMs: 160,
            holdMs: 2200,
            releaseMs: 850,
            overshootMultiplier: 1.0,
        },
    ],
    [
        3,
        {
            preset: "angry",
            intensity: 0.38,
            attackMs: 160,
            holdMs: 2200,
            releaseMs: 650,
            overshootMultiplier: 1.0,
        },
    ],
    [
        4,
        {
            preset: "happy",
            intensity: 0.34,
            attackMs: 160,
            holdMs: 2200,
            releaseMs: 720,
            overshootMultiplier: 1.18,
        },
    ],
    [
        5,
        {
            preset: "surprised",
            intensity: 0.46,
            attackMs: 110,
            holdMs: 700,
            releaseMs: 580,
            overshootMultiplier: 1.22,
        },
    ],
]);

/** 感情コードに対応するエンベロープ仕様を返す。未対応・0 の場合は `undefined`。 */
export function resolveEmotionEnvelopeByCode(code: number): EmotionEnvelopeSpec | undefined {
    return EMOTION_ENVELOPE_BY_CODE.get(code);
}
