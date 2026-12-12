import { SRGBColorSpace } from "three";
import { WebGPURenderer, type WebGPURendererParameters } from "three/webgpu";
import { frontendLogger } from "../../shared/logging/appLogger";

/** 描画方式の選択単位となるページ・用途区分。 */
export type VrmRendererPageKind =
    | "simple-vrm"
    | "motion-debug"
    | "looking-glass-vrm"
    | "vrm360"
    | "portrait";

/** `WebGPURenderer.init()` 完了後に実際に採用された描画方式。 */
export type VrmRendererActualBackend = "webgpu" | "webgl2";

/** 選択結果と、その描画方式を選んだ根拠。 */
export type VrmRendererBackendSelection = {
    forceWebGL: boolean;
    reason: "override" | "obs" | "xr-page" | "portrait" | "auto";
};

/** 描画方式の選択入力。試験用途だけ `forceWebGL` で明示上書きできる。 */
export type VrmRendererSelectionOptions = {
    page: VrmRendererPageKind;
    /** 試験・検証用の明示指定。一般向けの利用者設定はここへ接続しない。 */
    forceWebGL?: boolean;
    /** OBS 判定の明示注入。省略時は `window` の `obsstudio` 有無を参照する。 */
    isObs?: boolean;
};

/** `WebGPURenderer` の初期化オプション。透過・AA・色空間・寸法・ピクセル比の現行値を引き継ぐ。 */
export type CreateVrmRendererOptions = VrmRendererSelectionOptions & {
    width: number;
    height: number;
    pixelRatio: number;
    alpha?: boolean;
    antialias?: boolean;
    updateStyle?: boolean;
    /** 単体試験で実GPU生成を差し替えるための任意のファクトリ。 */
    createRenderer?: (parameters: WebGPURendererParameters) => VrmWebGpuRendererLike;
};

/** 初期化済み描画器と、指定条件・実バックエンドの対応。 */
export type InitializedVrmRenderer<TRenderer extends VrmWebGpuRendererLike = WebGPURenderer> = {
    renderer: TRenderer;
    selection: VrmRendererBackendSelection;
    actualBackend: VrmRendererActualBackend;
};

/** `WebGPURenderer` の初期化・破棄・バックエンド判定に必要な最小構造。 */
export type VrmWebGpuRendererLike = {
    outputColorSpace: string;
    setSize: (width: number, height: number, updateStyle?: boolean) => void;
    setPixelRatio: (value: number) => void;
    init: () => Promise<unknown>;
    dispose: () => void;
    backend?: unknown;
};

declare global {
    interface Window {
        /** 試験・実機比較用の描画方式固定口。一般向けの設定 UI からは操作しない。 */
        __SINCRO_VRM_FORCE_WEBGL__?: boolean;
    }
}

/** OBS Studio のブラウザーソース環境かを既存の `obsstudio` 判定で調べる。 */
export function isObsStudioBrowser(): boolean {
    return typeof window !== "undefined" && "obsstudio" in window;
}

/** 試験・実機比較向けの `forceWebGL` 上書き指定を window フラグまたは URL クエリから読む。 */
export function readVrmRendererForceWebGlOverride(): boolean | undefined {
    if (typeof window === "undefined") return undefined;
    if (typeof window.__SINCRO_VRM_FORCE_WEBGL__ === "boolean") {
        return window.__SINCRO_VRM_FORCE_WEBGL__;
    }
    const query = window.location?.search;
    if (!query) return undefined;
    const raw = new URLSearchParams(query).get("vrmForceWebGL");
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
    return undefined;
}

/**
 * ページ種別と OBS 判定から `WebGPURenderer` の `forceWebGL` 指定を決定する。
 *
 * - 試験用の明示指定 (`forceWebGL`) があれば最優先する。
 * - 顔アイコンの一時撮影、OBS、Looking Glass を起動できる 2 ページは初回から WebGL 2 固定とする。
 * - 通常画面 (`simple-vrm`) と動作検証画面 (`motion-debug`) は WebGPU 優先（未対応時は自動移行）とする。
 */
export function resolveVrmRendererBackendSelection(
    options: VrmRendererSelectionOptions,
): VrmRendererBackendSelection {
    if (options.forceWebGL !== undefined) {
        return { forceWebGL: options.forceWebGL, reason: "override" };
    }
    if (options.page === "portrait") {
        return { forceWebGL: true, reason: "portrait" };
    }
    const isObs = options.isObs ?? isObsStudioBrowser();
    if (isObs) {
        return { forceWebGL: true, reason: "obs" };
    }
    if (options.page === "looking-glass-vrm" || options.page === "vrm360") {
        return { forceWebGL: true, reason: "xr-page" };
    }
    return { forceWebGL: false, reason: "auto" };
}

/** 初期化完了後の `WebGPURenderer` が実際に選択したバックエンドを識別する。 */
export function detectWebGpuRendererBackend(
    renderer: Pick<VrmWebGpuRendererLike, "backend">,
): VrmRendererActualBackend | undefined {
    const backend = renderer.backend;
    if (!backend || typeof backend !== "object") return undefined;
    if ("isWebGPUBackend" in backend && backend.isWebGPUBackend === true) return "webgpu";
    if ("isWebGLBackend" in backend && backend.isWebGLBackend === true) return "webgl2";
    return undefined;
}

/**
 * 出力先に応じた設定で `WebGPURenderer` を生成し、`init()` 完了まで待機して返す。
 *
 * WebGPU・WebGL 2 の双方で初期化に失敗した場合やバックエンドを識別できない場合は、
 * 未採用の描画資源を `dispose()` で回収してから呼び出し元へ例外を送出する。
 */
export async function createInitializedVrmRenderer(
    options: CreateVrmRendererOptions,
): Promise<InitializedVrmRenderer<VrmWebGpuRendererLike>> {
    const selection = resolveVrmRendererBackendSelection(options);
    const parameters: WebGPURendererParameters = {
        alpha: options.alpha ?? true,
        antialias: options.antialias ?? true,
        forceWebGL: selection.forceWebGL,
    };
    const renderer = options.createRenderer
        ? options.createRenderer(parameters)
        : new WebGPURenderer(parameters);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.setSize(options.width, options.height, options.updateStyle ?? true);
    renderer.setPixelRatio(options.pixelRatio);

    try {
        await renderer.init();
        const actualBackend = detectWebGpuRendererBackend(renderer);
        if (!actualBackend) {
            throw new Error("Initialized WebGPURenderer did not expose a known backend.");
        }
        if (!selection.forceWebGL && actualBackend === "webgl2") {
            frontendLogger.info("WebGPURenderer fell back to WebGL 2 backend.", {
                page: options.page,
            });
        } else {
            frontendLogger.info("WebGPURenderer initialized.", {
                page: options.page,
                backend: actualBackend,
                forceWebGL: selection.forceWebGL,
                reason: selection.reason,
            });
        }
        return { renderer, selection, actualBackend };
    } catch (error) {
        try {
            renderer.dispose();
        } catch (disposeError) {
            // 初期化失敗時の片付けで例外が出ても、元の初期化エラーを呼び出し元へ優先して返す。
            frontendLogger.warn("Failed to dispose uninitialized WebGPURenderer.", {
                error: disposeError,
            });
        }
        throw error;
    }
}

/** 製品コードから具象の `WebGPURenderer` を取得するためのラッパー。 */
export async function createWebGpuVrmRenderer(
    options: Omit<CreateVrmRendererOptions, "createRenderer">,
): Promise<InitializedVrmRenderer<WebGPURenderer>> {
    const selection = resolveVrmRendererBackendSelection(options);
    const parameters: WebGPURendererParameters = {
        alpha: options.alpha ?? true,
        antialias: options.antialias ?? true,
        forceWebGL: selection.forceWebGL,
    };
    const renderer = new WebGPURenderer(parameters);
    const initialized = await createInitializedVrmRenderer({
        ...options,
        createRenderer: () => renderer,
    });
    return {
        renderer,
        selection: initialized.selection,
        actualBackend: initialized.actualBackend,
    };
}
