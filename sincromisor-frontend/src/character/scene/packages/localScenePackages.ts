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
import type { LocalScenePackage } from "./localSceneZip";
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

// 初期化を開始したタブでは、処理に失敗しても保存停止を解除しない。別タブの保留中操作は世代照合で止める。
let writesStopped = false;

/** 操作開始時の世代と現在の世代が異なるか、このタブの保存が停止中なら登録・削除を中止する。 */
function checkWritable(generation: UserStorageResetGeneration): void {
    if (writesStopped || generation !== readUserStorageResetGeneration()) {
        throw new Error("Scene package operation was cancelled by a settings reset.");
    }
}

/** 全ページに共通の個人パッケージの定義を返す。読込障害は呼び出し元へ伝える。 */
export async function listLocalScenePackages(): Promise<ScenePackage[]> {
    return withUserStorageLock(listStoredScenes);
}

/**
 * 個人パッケージを取得する。入力はlocal:接頭辞を含まない定義内のID。
 * 存在しない場合だけundefinedを返し、読込障害と区別する。
 */
export async function readLocalScenePackage(id: string): Promise<LocalScenePackage | undefined> {
    return withUserStorageLock(() => readStoredScene(id));
}

/**
 * 個人背景のZIPを検証してブラウザーに登録し、保存できた定義を返す。
 * 画像の検査中に他の保存や初期化を待たせないようZIP検証をロック外で行い、保存直前に初期化世代を照合する。
 * 途中で失敗した場合も既存パッケージを変更しない。重複IDの登録はLocalSceneDuplicateErrorになる。
 */
export async function importLocalScenePackage(file: Blob): Promise<ScenePackage> {
    const generation = readUserStorageResetGeneration();
    checkWritable(generation);
    // 初期復元・一覧表示・全設定初期化ではZIPの展開処理が不要なため、取込操作時にだけ読み込む。
    const { readLocalSceneZip } = await import("./localSceneZip");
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

/**
 * local:接頭辞を含まない定義内のIDで個人パッケージを削除する。
 * 初期化前に開始し、初期化後まで保留された削除は取り消す。登録がなければ何も変更しない。
 */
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

/**
 * 全設定の初期化に伴い、このブラウザーの個人パッケージをすべて削除する。
 * 呼び出し元が共通ロックを保持し、初期化世代を更新してから呼ぶ。削除失敗は呼び出し元へ伝える。
 */
export async function clearLocalScenePackages(): Promise<void> {
    await clearStoredScenes();
}
