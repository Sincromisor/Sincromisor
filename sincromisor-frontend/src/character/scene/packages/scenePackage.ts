import { z } from "zod";

/** サーバー側のパス解釈とZIP内のパス解釈が同じになる文字だけを許す。 */
export const packageId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const assetPath = z
    .string()
    .max(240)
    .regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:webp|png)$/);
const pair = z.strictObject({ rich: assetPath, light: assetPath });
const unit = z.number().min(0).max(1);
const windowArt = z.strictObject({
    kind: z.literal("window"),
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
const manifest = z.strictObject({
    version: z.literal(1),
    id: packageId,
    label: z.string().trim().min(1).max(80),
    lighting: z.enum(["room", "room-low"]).default("room"),
    art: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("image"), image: assetPath }),
        windowArt,
    ]),
});
export type ScenePackage = z.infer<typeof manifest>;
export type WindowArt = z.infer<typeof windowArt>;
export type PackageSource = "catalog" | "local";

/** 資材を取得せず、両方の配布元に共通の形式検証を行う。 */
export function parseScenePackage(input: unknown): ScenePackage {
    const result = manifest.safeParse(input);
    if (!result.success) {
        const path = result.error.issues[0]?.path.join(".") || "scene.json";
        throw new Error(`背景の定義を確認してください（${path}）。`);
    }
    return result.data;
}

/** 同じ画像を複数の役割に使った場合も取り込みは一度で済む。 */
export function packageAssets({ art }: ScenePackage): string[] {
    if (art.kind === "image") return [art.image];
    return [
        ...new Set([
            ...art.months,
            ...[art.room, art.low, art.middle, art.high].flatMap((p) => [p.rich, p.light]),
            art.rain,
            art.snow,
        ]),
    ];
}

/** 組み込みの短いIDを保持し、各配布元の名前空間を独立させる。 */
export function packageKey(source: PackageSource, pkg: ScenePackage) {
    return `${source}:${pkg.id}` as const;
}
