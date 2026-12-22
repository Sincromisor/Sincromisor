/**
 * module Worker 内で MediaPipe Tasks Vision の Emscripten WASM loader を読み込めるよう橋渡しする。
 */
type MediaPipeWorkerGlobal = typeof self & {
    import?: (path: string) => Promise<unknown>;
};

/** Vite の `?import` クエリを取り除き、fetch 可能な実体パスへ正規化する。 */
export function normalizeMediaPipeImportPath(path: string): string {
    return path.replace("?import&", "?").replace("&import", "");
}

/** module Worker のグローバル空間へ MediaPipe 向けの `import` シムを一度だけ登録する。 */
export function installMediaPipeWorkerImportShim(workerGlobal: MediaPipeWorkerGlobal): void {
    workerGlobal.import ??= async (path: string) => {
        const response = await fetch(normalizeMediaPipeImportPath(path));
        if (!response.ok) {
            throw new Error(
                `Failed to fetch MediaPipe wasm loader: ${response.status} ${response.statusText}`,
            );
        }
        const code = await response.text();
        new Function(
            "self",
            `${code}\n;self.ModuleFactory = typeof ModuleFactory !== "undefined" ? ModuleFactory : self.ModuleFactory;`,
        )(workerGlobal);
    };
}
