import { z } from "zod";

import { packageId } from "./scenePackageKey";

/**
 * 素材の相対パスの検証規則。
 * サーバー側のパス解釈とZIP内のパス解釈が同じになる文字だけを許し、PNGとWebPに限定する。
 */
export const assetPath = z
    .string()
    .max(240)
    .regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:webp|png)$/);

/** 高画質用と軽量表示用の画像パスの組。単一パス指定時は両方に同じパスが入る。 */
export type ImagePair = {
    readonly rich: string;
    readonly light: string;
};

const imageRef = z
    .union([assetPath, z.strictObject({ rich: assetPath, light: assetPath })])
    .transform(
        (value): ImagePair => (typeof value === "string" ? { rich: value, light: value } : value),
    );

const unit = z.number().min(0).max(1);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);

/** 時刻アンカーの正規化表現。時計基準は0時からの分数、太陽基準は日の出・日没からの分数。 */
export type TimeAnchor =
    | { readonly kind: "clock"; readonly minute: number }
    | { readonly kind: "sun"; readonly event: "sunrise" | "sunset"; readonly offset: number };

const CLOCK_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SUN_EVENT_PATTERN = /^(sunrise|sunset)(?:([+-])(\d{1,3})m)?$/;
const MAX_SUN_OFFSET_MINUTES = 720;

const timeAnchor = z.string().transform((raw, ctx): TimeAnchor => {
    const clock = CLOCK_PATTERN.exec(raw);
    if (clock) {
        return { kind: "clock", minute: Number(clock[1]) * 60 + Number(clock[2]) };
    }
    const sun = SUN_EVENT_PATTERN.exec(raw);
    if (sun) {
        const event = sun[1] === "sunrise" ? "sunrise" : "sunset";
        const magnitude = sun[3] ? Number(sun[3]) : 0;
        const offset = sun[2] === "-" ? -magnitude : magnitude;
        if (Math.abs(offset) <= MAX_SUN_OFFSET_MINUTES) {
            return { kind: "sun", event, offset };
        }
    }
    ctx.addIssue({
        code: "custom",
        message: "Expected HH:MM or sunrise/sunset with optional ±Nm offset within 720m.",
    });
    return z.NEVER;
});

const monthMap = z.strictObject({
    default: assetPath,
    "1": assetPath.optional(),
    "2": assetPath.optional(),
    "3": assetPath.optional(),
    "4": assetPath.optional(),
    "5": assetPath.optional(),
    "6": assetPath.optional(),
    "7": assetPath.optional(),
    "8": assetPath.optional(),
    "9": assetPath.optional(),
    "10": assetPath.optional(),
    "11": assetPath.optional(),
    "12": assetPath.optional(),
});

const MONTH_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"] as const;

const monthsField = z
    .union([assetPath, z.array(assetPath).length(12), monthMap])
    .transform((value): string[] => {
        if (typeof value === "string") return Array.from({ length: 12 }, () => value);
        if (Array.isArray(value)) return value;
        return MONTH_KEYS.map((key) => value[key] ?? value.default);
    });

/** 太陽の投影角（度）と対応する日差し室内画の組。 */
export type SunlightStop = {
    readonly angle: number;
    readonly image: ImagePair;
};

const DEFAULT_SINGLE_SUNLIGHT_ANGLE = 48;

const sunlightStop = z.strictObject({
    angle: z.number().min(0).max(90),
    image: imageRef,
});

const sunlightField = z
    .union([
        imageRef,
        z
            .array(sunlightStop)
            .min(1)
            .max(16)
            .refine((stops) => new Set(stops.map((s) => s.angle)).size === stops.length, {
                message: "Duplicate sunlight angles are not allowed.",
            }),
    ])
    .optional()
    .transform((value): SunlightStop[] => {
        if (!value) return [];
        if (!Array.isArray(value)) {
            return [{ angle: DEFAULT_SINGLE_SUNLIGHT_ANGLE, image: value }];
        }
        return [...value].sort((a, b) => a.angle - b.angle);
    });

/**
 * 1日の特定区間（from〜to）と前後フェードに対する環境・素材の重ね合わせ定義。
 * 環境補正（色・明るさ・室内灯）と画像固有フィールド（room・sky）を同一区間上で記述できる。
 */
const dayPhase = z.strictObject({
    from: timeAnchor,
    to: timeAnchor,
    fadeIn: z.int().min(0).max(MAX_SUN_OFFSET_MINUTES).default(0),
    fadeOut: z.int().min(0).max(MAX_SUN_OFFSET_MINUTES).default(0),
    room: imageRef.optional(),
    sky: assetPath.optional(),
    skyColor: color.optional(),
    keyColor: color.optional(),
    brightnessOffset: z.number().min(-1).max(1).optional(),
    lampOffset: z.number().min(-1).max(1).optional(),
});

/** 正規化済みの時間帯区間定義。 */
export type DayPhase = z.infer<typeof dayPhase>;

const windowArt = z.strictObject({
    kind: z.literal("window"),
    months: monthsField,
    room: imageRef,
    sunlight: sunlightField,
    rain: assetPath.optional(),
    snow: assetPath.optional(),
    timeline: z.array(dayPhase).min(1).max(64).optional(),
    aspect: z.number().min(0.1).max(10),
    anchor: unit,
    // 上・右・下・左の順。窓外の描画範囲を原画の相対寸法で指定する。
    inset: z.tuple([unit, unit, unit, unit]).refine(([t, r, b, l]) => t + b < 1 && r + l < 1),
});

const imageArt = z.strictObject({ kind: z.literal("image"), image: assetPath });

const manifest = z.strictObject({
    version: z.literal(1),
    id: packageId,
    label: z.string().trim().min(1).max(80),
    lighting: z.enum(["room", "room-low"]).default("room"),
    art: z.discriminatedUnion("kind", [imageArt, windowArt]),
});

// IndexedDBには時刻の解析結果と、省略した日差しを表す空配列が格納される。
// ZIPや配布定義の入力規則にはこの表現を加えず、保存済みの値だけを同じ範囲で検証する。
const storedTime = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("clock"), minute: z.int().min(0).max(1439) }),
    z.strictObject({
        kind: z.literal("sun"),
        event: z.enum(["sunrise", "sunset"]),
        offset: z.int().min(-MAX_SUN_OFFSET_MINUTES).max(MAX_SUN_OFFSET_MINUTES),
    }),
]);
const storedPhase = dayPhase.extend({ from: storedTime, to: storedTime });
const storedWindow = windowArt.extend({
    sunlight: z.union([z.tuple([]), sunlightField]),
    timeline: z.array(storedPhase).min(1).max(64).optional(),
});

/** 個人背景の一覧と個別取得で共有する保存形式。未対応の定義は一覧でのみ読み飛ばす。 */
export const storedScenePackage = manifest.extend({
    art: z.discriminatedUnion("kind", [imageArt, storedWindow]),
});

/** 静的配布と個人ZIPに共通する検証・正規化済みの背景定義。 */
export type ScenePackage = z.infer<typeof manifest>;

/**
 * 月・日差し・降水・時間帯に応じて重ねる窓辺の画像定義。
 * monthsは1月から12月の順へ正規化済み、sunlightは太陽投影角の昇順へ正規化済み。
 */
export type WindowArt = z.infer<typeof windowArt>;

/** 未検証の定義から共通形式の背景を読み取る。形式違反は例外で伝え、画像の取得・内容検査は行わない。 */
export function parseScenePackage(input: unknown): ScenePackage {
    const result = manifest.safeParse(input);
    if (!result.success) {
        const path = result.error.issues[0]?.path.join(".") || "scene.json";
        throw new Error(`背景の定義を確認してください（${path}）。`);
    }
    return result.data;
}

/** パッケージが参照する相対パスの一覧を返す。同じ画像を複数の役割で使う場合は1件にまとめる。 */
export function packageAssets({ art }: ScenePackage): string[] {
    if (art.kind === "image") return [art.image];
    return [
        ...new Set([
            ...art.months,
            art.room.rich,
            art.room.light,
            ...art.sunlight.flatMap((stop) => [stop.image.rich, stop.image.light]),
            ...(art.rain ? [art.rain] : []),
            ...(art.snow ? [art.snow] : []),
            ...(art.timeline ?? []).flatMap((phase) => [
                ...(phase.room ? [phase.room.rich, phase.room.light] : []),
                ...(phase.sky ? [phase.sky] : []),
            ]),
        ]),
    ];
}
