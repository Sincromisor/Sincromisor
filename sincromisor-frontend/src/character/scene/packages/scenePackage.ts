import { z } from "zod";

/**
 * パッケージの定義と配信ディレクトリーに使うIDの検証規則。
 * 配布元を示す接頭辞は設定への保存時に付けるため、定義内のIDには含めない。
 */
export const packageId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
/**
 * 素材の相対パスの検証規則。
 * サーバー側のパス解釈とZIP内のパス解釈が同じになる文字だけを許し、PNGとWebPに限定する。
 */
export const assetPath = z
    .string()
    .max(240)
    .regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:webp|png)$/);
const pair = z.strictObject({ rich: assetPath, light: assetPath });
const unit = z.number().min(0).max(1);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
/** 時刻は現地の0時からの分数、太陽基準は選択月の日の出・日没からの分数。 */
const dayFrame = z.strictObject({
    at: z.union([
        z.int().min(0).max(1439),
        z.strictObject({
            event: z.enum(["sunrise", "sunset"]),
            offset: z.int().min(-720).max(720),
        }),
    ]),
    room: pair.optional(),
    sky: assetPath.optional(),
    skyColor: color.optional(),
    keyColor: color.optional(),
    brightness: z.number().min(0).max(2).optional(),
    lamp: unit.optional(),
});
/** パッケージの一時点で作者が上書きする照明値と素材。 */
export type DayFrame = z.infer<typeof dayFrame>;
const windowArt = z.strictObject({
    kind: z.literal("window"),
    timeline: z.array(dayFrame).min(1).max(1440).optional(),
    months: z.array(assetPath).length(12),
    room: pair,
    low: pair,
    middle: pair,
    high: pair,
    rain: assetPath,
    snow: assetPath,
    aspect: z.number().min(0.1).max(10),
    anchor: unit,
    // 上・右・下・左の順。窓外の描画範囲を原画の相対寸法で指定する。
    inset: z.tuple([unit, unit, unit, unit]).refine(([t, r, b, l]) => t + b < 1 && r + l < 1),
});
const manifest = z
    .strictObject({
        version: z.union([z.literal(1), z.literal(2)]),
        id: packageId,
        label: z.string().trim().min(1).max(80),
        lighting: z.enum(["room", "room-low"]).default("room"),
        art: z.discriminatedUnion("kind", [
            z.strictObject({ kind: z.literal("image"), image: assetPath }),
            windowArt,
        ]),
    })
    .refine((pkg) => pkg.version === 2 || pkg.art.kind !== "window" || !pkg.art.timeline, {
        path: ["art", "timeline"],
    });
/** 静的配布と個人ZIPに共通する検証済み背景定義。版1は既定の一日を使う。 */
export type ScenePackage = z.infer<typeof manifest>;
/**
 * 月・照明・降水に応じて重ねる窓辺の画像定義。
 * monthsは1月から12月の順。室内の各照明には高画質用と軽量表示用の画像を指定する。
 * aspectは原画の幅÷高さ、anchorは横方向の切り抜き位置（0〜1）、insetは原画に対する上・右・下・左の順の余白の割合。
 */
export type WindowArt = z.infer<typeof windowArt>;
/** 静的配布をcatalog、利用者が登録したパッケージをlocalとして区別する。 */
export type PackageSource = "catalog" | "local";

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
            ...[art.room, art.low, art.middle, art.high].flatMap((p) => [p.rich, p.light]),
            art.rain,
            art.snow,
            ...(art.timeline ?? []).flatMap((frame) => [
                ...(frame.room ? [frame.room.rich, frame.room.light] : []),
                ...(frame.sky ? [frame.sky] : []),
            ]),
        ]),
    ];
}

/** 設定の保存と選択に使う背景IDを返す。配布元の接頭辞によって同じIDの背景を区別する。 */
export function packageKey(source: PackageSource, pkg: ScenePackage) {
    return `${source}:${pkg.id}` as const;
}
