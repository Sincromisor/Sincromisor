/** 端末設定・保存VRM・個人背景・声色見本の更新と初期化で共通のロック名および初期化世代の保存キー。 */
export const userStorageResetKey = "sincromisor:reset-generation";

/** ブラウザー内の初期化世代。nullはまだ初期化されていない状態を表す。 */
export type UserStorageResetGeneration = string | null;

/** 現在の初期化世代を取得する。操作開始時と保存直前を比較して古い操作を取り消すために使う。 */
export function readUserStorageResetGeneration(): UserStorageResetGeneration {
    return globalThis.window?.localStorage?.getItem(userStorageResetKey) ?? null;
}

/**
 * 端末データに対する操作を同一オリジンの共通ロック内で実行する。
 * Cache StorageやIndexedDBへの非同期書込みも、処理が終わるまでロックを保持する。
 * 非対応環境では通常の保存を続け、オリジン全体を変更する初期化は呼び出し元で拒否する。
 */
export function withUserStorageLock<T>(operation: () => T): T | Promise<Awaited<T>> {
    const locks = globalThis.window?.navigator?.locks;
    return locks ? locks.request(userStorageResetKey, operation) : operation();
}
