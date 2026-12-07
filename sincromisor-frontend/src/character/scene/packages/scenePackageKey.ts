import { z } from "zod";

/** 定義・配信ディレクトリー・保存IDに共通する、接頭辞を含まない識別子。 */
export const packageId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** ブラウザーに追加した背景と管理者が配布した背景を区別する登録元。 */
export type PackageSource = "catalog" | "local";

/** 登録元と定義内のIDを組み合わせた設定保存用の識別子。 */
export type PackageKey = `${PackageSource}:${string}`;

/** 検証済みの定義内のIDに登録元を付ける。同名の個人背景と配布背景を別々に選択できる。 */
export function packageKey(source: PackageSource, id: string): PackageKey {
    return `${source}:${id}`;
}

/** 登録一覧の読み込み前にも保存値を解釈する。組み込みIDと形式違反は対象外とする。 */
export function parsePackageKey(value: unknown) {
    if (typeof value !== "string") return undefined;
    const separator = value.indexOf(":");
    if (separator < 0) return undefined;
    const source = value.slice(0, separator);
    if (source !== "local" && source !== "catalog") return undefined;
    const id = packageId.safeParse(value.slice(separator + 1));
    if (!id.success) return undefined;
    return { source, id: id.data } as const;
}
