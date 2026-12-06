import {
    readUserStorageResetGeneration,
    type UserStorageResetGeneration,
    withUserStorageLock,
} from "../../../shared/storage/userStorageReset";
import {
    addStoredScene,
    clearStoredScenes,
    deleteStoredScene,
    listStoredScenes,
    readStoredScene,
} from "./localSceneStorage";
import { type LocalScenePackage, readLocalSceneZip } from "./localSceneZip";
import type { ScenePackage } from "./scenePackage";

export { LocalSceneImportError } from "./localSceneImportError";
export type { LocalScenePackage } from "./localSceneZip";

/** 同じ個人IDで追加を試みた場合に、既存データを変更せず通知する。 */
export class LocalSceneDuplicateError extends Error {
    constructor(readonly cause: unknown) {
        super("A local scene package with the same ID already exists.");
        this.name = "LocalSceneDuplicateError";
    }
}

let writesStopped = false;

function checkWritable(generation: UserStorageResetGeneration): void {
    if (writesStopped || generation !== readUserStorageResetGeneration()) {
        throw new Error("Scene package operation was cancelled by a settings reset.");
    }
}

/** 全ページに共通の個人パッケージの定義を返す。読込障害は呼び出し元へ伝える。 */
export async function listLocalScenePackages(): Promise<ScenePackage[]> {
    return withUserStorageLock(listStoredScenes);
}

/** 定義内のIDで取得する。存在しない場合だけundefinedを返し、読込障害と区別する。 */
export async function readLocalScenePackage(id: string): Promise<LocalScenePackage | undefined> {
    return withUserStorageLock(() => readStoredScene(id));
}

/**
 * ZIP検証をロック外で行い、保存直前に初期化世代を照合する。
 * 途中で失敗した場合も既存パッケージを変更しない。重複IDは再登録できない。
 */
export async function importLocalScenePackage(file: Blob): Promise<ScenePackage> {
    const generation = readUserStorageResetGeneration();
    checkWritable(generation);
    const scene = await readLocalSceneZip(file);
    await withUserStorageLock(async () => {
        checkWritable(generation);
        try {
            await addStoredScene(scene);
        } catch (error) {
            if (error instanceof DOMException && error.name === "ConstraintError") {
                throw new LocalSceneDuplicateError(error);
            }
            throw error;
        }
    });
    return scene.definition;
}

/** 定義内のIDで個人パッケージを削除する。初期化後に別タブから登録された同じIDは消さない。 */
export async function deleteLocalScenePackage(id: string): Promise<void> {
    const generation = readUserStorageResetGeneration();
    await withUserStorageLock(async () => {
        checkWritable(generation);
        await deleteStoredScene(id);
    });
}

/** 初期化を開始したタブの登録・削除を再読込まで止める。 */
export function stopLocalSceneSaving(): void {
    writesStopped = true;
}

/** 全設定初期化専用。呼び出し元が共通ロックを保持している間に削除する。 */
export async function clearLocalScenePackages(): Promise<void> {
    await clearStoredScenes();
}
