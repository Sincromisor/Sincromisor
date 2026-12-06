// 端末設定・保存VRM・個人背景の更新・初期化には、同一オリジンで共通のロックを使う。
export const userStorageResetKey = "sincromisor:reset-generation";

export type UserStorageResetGeneration = string | null;

/** nullは、このブラウザーに初期化の記録がまだない状態を表す。 */
export function readUserStorageResetGeneration(): UserStorageResetGeneration {
    return globalThis.window?.localStorage?.getItem(userStorageResetKey) ?? null;
}

/**
 * Cache StorageやIndexedDBへの非同期書込みも、処理が終わるまでロックを保持する。
 * 非対応環境では通常の保存を続け、オリジン全体を変更する初期化は呼び出し元で拒否する。
 */
export function withUserStorageLock<T>(operation: () => T): T | Promise<Awaited<T>> {
    const locks = globalThis.window?.navigator?.locks;
    return locks ? locks.request(userStorageResetKey, operation) : operation();
}
