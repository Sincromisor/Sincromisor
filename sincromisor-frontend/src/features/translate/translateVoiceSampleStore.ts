import {
    readUserStorageResetGeneration,
    withUserStorageLock,
} from "../../shared/storage/userStorageReset";
import { isVoiceSample } from "./translateTypes";

const DATABASE = "sincromisor-translate-voice";
const STORE = "samples";
const KEY = "custom";
let writesStopped = false;

/** 見本保存を初期化開始から再読込まで停止する。 */
export function stopTranslateVoiceSaving(): void {
    writesStopped = true;
}

async function openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) {
            reject(new Error("Voice sample storage is unavailable."));
            return;
        }
        const request = indexedDB.open(DATABASE, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("Voice sample storage could not be opened."));
    });
}

async function transact(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest,
): Promise<unknown> {
    const db = await openDatabase();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const request = operation(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(request.result);
            tx.onabort = () => reject(new Error("Voice sample storage transaction failed."));
            tx.onerror = () => reject(new Error("Voice sample storage transaction failed."));
        });
    } catch {
        // IndexedDBの例外原文に保存データが含まれる可能性がある。
        throw new Error("Voice sample storage transaction failed.");
    } finally {
        db.close();
    }
}

/** カスタム見本のPCMだけを保存する。保存不能時は固定エラーを返す。 */
export async function saveTranslateVoiceSample(
    sample: string,
    generation = readUserStorageResetGeneration(),
): Promise<void> {
    if (!isVoiceSample(sample)) throw new Error("Invalid voice sample.");
    await withUserStorageLock(async () => {
        if (writesStopped || generation !== readUserStorageResetGeneration())
            throw new Error("Voice sample save cancelled by reset.");
        await transact("readwrite", (store) => store.put(sample, KEY));
    });
}

/** 保存済みの見本を復元する。未保存・利用不能ならundefinedを返す。 */
export async function loadTranslateVoiceSample(): Promise<string | undefined> {
    try {
        const value = await withUserStorageLock(() =>
            transact("readonly", (store) => store.get(KEY)),
        );
        return isVoiceSample(value) ? value : undefined;
    } catch {
        // 保存領域を利用できない場合も見本なしで画面を開始できる。
        return undefined;
    }
}

/** 共通初期化ロック内で見本を削除する。削除失敗は初期化側へ伝える。 */
export async function clearTranslateVoiceSample(): Promise<void> {
    if (!globalThis.indexedDB) return;
    await transact("readwrite", (store) => store.delete(KEY));
}

/** 通常の見本削除を共通ロック内で行う。 */
export async function deleteTranslateVoiceSample(): Promise<void> {
    const generation = readUserStorageResetGeneration();
    await withUserStorageLock(async () => {
        if (writesStopped || generation !== readUserStorageResetGeneration())
            throw new Error("Voice sample deletion cancelled by reset.");
        await clearTranslateVoiceSample();
    });
}
