import { z } from "zod";
import type { LocalScenePackage } from "./localSceneZip";
import { packageAssets, parseScenePackage, type ScenePackage } from "./scenePackage";

const databaseName = "sincromisor-local-scenes";
const definitionsStore = "definitions";
const assetsStore = "assets";

/**
 * 一覧は定義だけを取得できるよう、定義と画像を分離する。
 * 追加・削除は両方のストアを同じトランザクションで変更し、片方だけを残さない。
 */
async function transaction(
    stores: string[],
    mode: IDBTransactionMode,
    operation: (transaction: IDBTransaction) => () => unknown,
): Promise<unknown> {
    const database = await openDatabase();
    try {
        return await new Promise<unknown>((resolve, reject) => {
            const transaction = database.transaction(stores, mode);
            try {
                const result = operation(transaction);
                // リクエスト成功後にも容量不足等で失敗し得るため、コミット完了まで待つ。
                transaction.oncomplete = () => resolve(result());
                transaction.onabort = () =>
                    reject(transaction.error ?? new Error("Scene storage transaction aborted."));
            } catch (error) {
                // 複数のリクエストを準備する途中で失敗した場合も、先行する変更を確定させない。
                transaction.abort();
                reject(error);
            }
        });
    } finally {
        database.close();
    }
}

function openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => {
            request.result.createObjectStore(definitionsStore, { keyPath: "id" });
            request.result.createObjectStore(assetsStore);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

/** 一覧では画像を取得せず、定義だけを共通形式で検証する。 */
export async function listStoredScenes(): Promise<ScenePackage[]> {
    const values = await transaction([definitionsStore], "readonly", (tx) => {
        const request = tx.objectStore(definitionsStore).getAll();
        return () => request.result;
    });
    return z.array(z.unknown()).parse(values).map(parseScenePackage);
}

/** 同一時点の定義と画像を取得し、欠損を登録なしとは区別する。 */
export async function readStoredScene(id: string): Promise<LocalScenePackage | undefined> {
    const result = await transaction([definitionsStore, assetsStore], "readonly", (tx) => {
        const definition = tx.objectStore(definitionsStore).get(id);
        const assets = tx.objectStore(assetsStore).get(id);
        return () => [definition.result, assets.result];
    });
    const [input, storedAssets] = z.tuple([z.unknown(), z.unknown()]).parse(result);
    if (input === undefined && storedAssets === undefined) return undefined;
    const definition = parseScenePackage(input);
    const assets = z.record(z.string(), z.instanceof(Blob)).parse(storedAssets);
    if (packageAssets(definition).some((path) => !(assets[path] instanceof Blob))) {
        throw new Error("Saved scene package is incomplete.");
    }
    return { definition, assets };
}

/** addは既存の同じIDを上書きせず、重複するとトランザクション全体を失敗させる。 */
export async function addStoredScene(scene: LocalScenePackage): Promise<void> {
    await transaction([definitionsStore, assetsStore], "readwrite", (tx) => {
        tx.objectStore(definitionsStore).add(scene.definition);
        tx.objectStore(assetsStore).add(scene.assets, scene.definition.id);
        return () => undefined;
    });
}

export async function deleteStoredScene(id: string): Promise<void> {
    await transaction([definitionsStore, assetsStore], "readwrite", (tx) => {
        tx.objectStore(definitionsStore).delete(id);
        tx.objectStore(assetsStore).delete(id);
        return () => undefined;
    });
}

export async function clearStoredScenes(): Promise<void> {
    await transaction([definitionsStore, assetsStore], "readwrite", (tx) => {
        tx.objectStore(definitionsStore).clear();
        tx.objectStore(assetsStore).clear();
        return () => undefined;
    });
}
