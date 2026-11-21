import {
    readUserStorageResetGeneration,
    type UserStorageResetGeneration,
    withUserStorageLock,
} from "../../../shared/storage/userStorageReset";

/** ダイアログが選択したVRMとサムネイルの保存・復元を管理する。 */
export class DialogVrmFileService {
    // 復元時にURLを再生成できるよう、文字列URLではなくBlobを保存する。
    private static readonly fileCacheName = "file-cache";
    private static readonly vrmFileCacheKey = "sincroVrmFile";
    private static readonly vrmThumbnailCacheKey = "sincroVrmThumbnail";

    private static writesStopped = false;
    private static readonly pendingWrites = new Set<Promise<void>>();
    private selectionGeneration?: UserStorageResetGeneration;

    /** 初期化を操作したタブで、再読込前に発生する追加保存を止める。 */
    static stopSaving(): void {
        DialogVrmFileService.writesStopped = true;
    }

    /** ファイル名で候補を選別する。VRMの内容はモデルの読込時に検証する。 */
    isVrmFile(file: File): boolean {
        return file.name.endsWith(".vrm");
    }

    /** 新しい選択の保存と旧サムネイルの削除をまとめ、初期化された世代の選択は取り消す。 */
    async saveVrmFile(file: File): Promise<void> {
        const generation = readUserStorageResetGeneration();
        if (!this.canWrite(generation)) {
            throw new Error("VRM selection was cancelled by a settings reset.");
        }
        await withUserStorageLock(async () => {
            if (!this.canWrite(generation)) {
                throw new Error("VRM selection was cancelled by a settings reset.");
            }
            await Promise.allSettled(DialogVrmFileService.pendingWrites);
            const cache = await caches.open(DialogVrmFileService.fileCacheName);
            await cache.delete(DialogVrmFileService.vrmThumbnailCacheKey);
            await cache.put(DialogVrmFileService.vrmFileCacheKey, new Response(file));
            this.selectionGeneration = generation;
        });
    }

    /** 保存された選択を復元し、以後のサムネイルが属する初期化世代を覚える。 */
    async loadVrmFileBlob(): Promise<Blob | undefined> {
        return withUserStorageLock(async () => {
            this.selectionGeneration = readUserStorageResetGeneration();
            return this.loadBlob(DialogVrmFileService.vrmFileCacheKey);
        });
    }

    /** 選択を復元・保存した時の世代と一致するサムネイルだけを保存する。 */
    async saveVrmThumbnailBlob(blob: Blob): Promise<void> {
        const generation = this.currentSelectionGeneration();
        await withUserStorageLock(async () => {
            if (!this.canWrite(generation)) return;
            const writing = (async () => {
                const cache = await caches.open(DialogVrmFileService.fileCacheName);
                await cache.put(DialogVrmFileService.vrmThumbnailCacheKey, new Response(blob));
            })();
            DialogVrmFileService.pendingWrites.add(writing);
            try {
                await writing;
            } finally {
                DialogVrmFileService.pendingWrites.delete(writing);
            }
        });
    }

    /** 前回のサムネイルを取得する。未保存ならundefinedを返す。 */
    async loadVrmThumbnailBlob(): Promise<Blob | undefined> {
        return withUserStorageLock(() => this.loadBlob(DialogVrmFileService.vrmThumbnailCacheKey));
    }

    /** サムネイルを持たないモデルに合わせ、同じ世代の保存画像を消す。 */
    async clearVrmThumbnailCache(): Promise<void> {
        const generation = this.currentSelectionGeneration();
        await withUserStorageLock(async () => {
            if (!this.canWrite(generation)) return;
            // Web Locksを使えない環境では、このタブで進行中の画像書込みを先に終える。
            await Promise.allSettled(DialogVrmFileService.pendingWrites);
            const cache = await caches.open(DialogVrmFileService.fileCacheName);
            await cache.delete(DialogVrmFileService.vrmThumbnailCacheKey);
        });
    }

    /** 呼び出し元がロックを保持した状態で、全対象ページの保存VRMと画像だけを削除する。 */
    static async clearSavedSelection(): Promise<void> {
        const cache = await caches.open(DialogVrmFileService.fileCacheName);
        const directories = [
            "/",
            "/simple-vrm/",
            "/vrm360/",
            "/looking-glass-vrm/",
            "/pages/simpleVrm/",
            "/pages/vrm360/",
            "/pages/lookingGlassVrm/",
        ];
        const paths = new Set(
            directories.flatMap((directory) => [
                directory + DialogVrmFileService.vrmFileCacheKey,
                directory + DialogVrmFileService.vrmThumbnailCacheKey,
            ]),
        );
        for (const request of await cache.keys()) {
            const url = new URL(request.url);
            if (url.origin === window.location.origin && paths.has(url.pathname)) {
                await cache.delete(request);
            }
        }
    }

    /** URL生成を選択側へ任せるため、保存時のBlobだけを返す。 */
    private async loadBlob(key: string): Promise<Blob | undefined> {
        const cache = await caches.open(DialogVrmFileService.fileCacheName);
        return (await cache.match(key))?.blob();
    }

    /** 初回復元前の既定モデルの画像も、最初に扱った世代に結び付ける。 */
    private currentSelectionGeneration(): UserStorageResetGeneration {
        if (this.selectionGeneration === undefined) {
            this.selectionGeneration = readUserStorageResetGeneration();
        }
        return this.selectionGeneration;
    }

    private canWrite(generation: UserStorageResetGeneration): boolean {
        return (
            !DialogVrmFileService.writesStopped && generation === readUserStorageResetGeneration()
        );
    }
}
