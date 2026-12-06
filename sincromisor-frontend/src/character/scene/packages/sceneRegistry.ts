import { type PackageSource, packageKey, type ScenePackage } from "./scenePackage";

/** ひとつの表示が所有する素材参照。表示の終了時に一括解放する。 */
export type SceneAssets = { url(path: string): string; release(): void };
export type RegisteredPackage = {
    manifest: ScenePackage;
    open(): SceneAssets | Promise<SceneAssets>;
};

let entries: ReadonlyMap<string, RegisteredPackage> = new Map();
const ready = new Set<PackageSource>();
const listeners = new Set<() => void>();

/** 一覧を配布元ごとに置き換える。取得失敗時には呼ばず、既存選択を保持する。 */
export function publishPackages(source: PackageSource, packages: RegisteredPackage[]) {
    const next = new Map(entries);
    for (const key of next.keys()) if (key.startsWith(`${source}:`)) next.delete(key);
    for (const pkg of packages) next.set(packageKey(source, pkg.manifest), pkg);
    ready.add(source);
    entries = next;
    for (const listener of listeners) listener();
}

export const registeredPackages = () => entries;
/** 保存IDの登録元を最後まで読めた場合だけ削除済みと判断できる。 */
export function missingPackage(id: string) {
    return [...ready].some((source) => id.startsWith(`${source}:`)) && !entries.has(id);
}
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
