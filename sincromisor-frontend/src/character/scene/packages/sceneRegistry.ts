import type { ScenePackage } from "./scenePackage";
import { type PackageSource, packageKey, parsePackageKey } from "./scenePackageKey";

/** ひとつの表示が所有する素材参照。表示の終了時に一括解放する。 */
export type SceneAssets = { url(path: string): string; release(): void };
/** 一覧には定義だけを載せ、実際に表示されるときに素材参照を開く。 */
export type RegisteredPackage = {
    manifest: ScenePackage;
    open(): SceneAssets | Promise<SceneAssets>;
};

let entries: ReadonlyMap<string, RegisteredPackage> = new Map();
const known = new Map<PackageSource, ReadonlySet<string>>();
const listeners = new Set<() => void>();

/** 一覧を配布元ごとに置き換える。取得失敗時には呼ばず、既存選択を保持する。 */
export function publishPackages(
    source: PackageSource,
    packages: RegisteredPackage[],
    ids: ReadonlySet<string> = new Set(packages.map((pkg) => pkg.manifest.id)),
) {
    const next = new Map(entries);
    for (const key of next.keys()) if (parsePackageKey(key)?.source === source) next.delete(key);
    for (const pkg of packages) next.set(packageKey(source, pkg.manifest.id), pkg);
    known.set(source, ids);
    entries = next;
    for (const listener of listeners) listener();
}

/** Reactの購読と設定の解決で同じ不変スナップショットを参照する。 */
export const registeredPackages = () => entries;
/** 保存IDの登録元を最後まで読めた場合だけ削除済みと判断できる。 */
export function missingPackage(id: string) {
    const key = parsePackageKey(id);
    return key !== undefined && known.get(key.source)?.has(key.id) === false;
}
/** 一覧の入れ替えを背景とVRMに通知する。戻り値で購読を解除できる。 */
export function subscribePackages(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** 共通検証済みの相対パスをパッケージ直下の配信URLへ写す。 */
export function staticAssets(root: string): SceneAssets {
    return { url: (path) => root + path, release: () => {} };
}
