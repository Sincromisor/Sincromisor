import { z } from "zod";
import type { LocalScenePackage } from "./localSceneZip";
import { packageAssets, type ScenePackage, storedScenePackage } from "./scenePackage";

// 個人パッケージの保存領域。定義をIDで引けるストアと、画像のBlobを同じIDで引くストアを使う。
// localScenePackagesが世代照合と共通ロックを担当し、このモジュールはIndexedDB内の原子性を担う。
const databaseName = "sincromisor-local-scenes";
const definitionsStore = "definitions";
const assetsStore = "assets";

/**
 * IndexedDBを開いてトランザクションを実行し、完了後に接続を閉じる。
 * operationはトランザクションが有効な間に要求を同期的に発行し、完了時に結果を取り出す関数を返す。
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

/** 保存済みの定義を個別に検証し、利用できる背景だけを返す。未対応の登録やその画像も削除しない。 */
export async function listStoredScenes(): Promise<ScenePackage[]> {
    const values = await transaction([definitionsStore], "readonly", (tx) => {
        const request = tx.objectStore(definitionsStore).getAll();
        return () => request.result;
    });
    return z
        .array(z.unknown())
        .parse(values)
        .flatMap((input) => {
            const result = storedScenePackage.safeParse(input);
            return result.success ? [result.data] : [];
        });
}

/**
 * 個人パッケージのIDを指定して定義と画像を同一時点で取得する。
 * 両方が存在しない場合だけundefinedを返し、片方だけが欠損した状態は異常として扱う。
 */
export async function readStoredScene(id: string): Promise<LocalScenePackage | undefined> {
    const result = await transaction([definitionsStore, assetsStore], "readonly", (tx) => {
        const definition = tx.objectStore(definitionsStore).get(id);
        const assets = tx.objectStore(assetsStore).get(id);
        return () => [definition.result, assets.result];
    });
    const [input, storedAssets] = z.tuple([z.unknown(), z.unknown()]).parse(result);
    if (input === undefined && storedAssets === undefined) return undefined;
    const definition = storedScenePackage.parse(input);
    const assets = z.record(z.string(), z.instanceof(Blob)).parse(storedAssets);
    if (packageAssets(definition).some((path) => !(assets[path] instanceof Blob))) {
        throw new Error("Saved scene package is incomplete.");
    }
    return { definition, assets };
}

/**
 * 検証済みの定義と画像を登録する。
 * addは既存の同じIDを上書きしないため、重複するとトランザクション全体が失敗する。
 */
export async function addStoredScene(scene: LocalScenePackage): Promise<void> {
    await transaction([definitionsStore, assetsStore], "readwrite", (tx) => {
        tx.objectStore(definitionsStore).add(scene.definition);
        tx.objectStore(assetsStore).add(scene.assets, scene.definition.id);
        return () => undefined;
    });
}

/**
 * 指定IDの定義と画像を一つのトランザクションで削除する。登録がなければ何も変更しない。
 * 呼び出し元が初期化との共通ロックを保持する。
 */
export async function deleteStoredScene(id: string): Promise<void> {
    await transaction([definitionsStore, assetsStore], "readwrite", (tx) => {
        tx.objectStore(definitionsStore).delete(id);
        tx.objectStore(assetsStore).delete(id);
        return () => undefined;
    });
}

/**
 * 全設定の初期化に使うため、個人パッケージの定義と画像を全件まとめて削除する。
 * 初期化側が共通ロックを保持している間に両ストアを同時に更新する。
 */
export async function clearStoredScenes(): Promise<void> {
    await transaction([definitionsStore, assetsStore], "readwrite", (tx) => {
        tx.objectStore(definitionsStore).clear();
        tx.objectStore(assetsStore).clear();
        return () => undefined;
    });
}
