import { type Camera, type Scene, type Vector2, WebGLRenderer } from "three";
import { VRButton } from "three/addons/webxr/VRButton.js";
import type { WebGPURenderer } from "three/webgpu";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { VRMDiagnostics } from "../vrmCharacter/vrmDiagnostics";
import type { VrmMaterialMode } from "../vrmCharacter/vrmModelLoader";
import type { PrepareVrmPortrait } from "../vrmCharacter/vrmPortraitImage";
import {
    createWebGpuVrmRenderer,
    type VrmRendererActualBackend,
    type VrmRendererBackendSelection,
    type VrmRendererPageKind,
} from "./vrmRendererBackend";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";

/** VRMScene が新旧描画器を同じ手順で扱うための共通型。移行完了後に WebGPURenderer へ一本化する。 */
export type VrmSceneRenderer = WebGLRenderer | WebGPURenderer;

/** ページの配置先とVRM設定。診断通知先はキャラクター管理へそのまま渡す。 */
export type VRMSceneOptions = {
    diagnostics?: VRMDiagnostics;
    canvasRoot: HTMLDivElement;
    characterControlLayer: HTMLElement;
    vrmUrl: string;
    /** 選択所有者から取得する読込中のURL保持。終了通知はモデル読込側が必ず返す。 */
    retainVrmUrl?: (url: string) => () => void;
    /** 通常ページの窓明かりと背景を有効にする。 */
    indoorScene?: boolean;
    xrMode?: boolean;
    preparePortrait?: PrepareVrmPortrait;
    loadSignal?: AbortSignal;
    enableInitialUpperBodyFraming?: boolean;
    /** 移行期間中の描画器選択。未指定時は現行の legacy を保つ。 */
    rendererMode?: "legacy" | "webgpu";
    rendererPage?: VrmRendererPageKind;
    forceWebGL?: boolean;
    materialMode?: VrmMaterialMode;
    /** 単体試験で非同期描画器初期化を制御するための任意のDI口。 */
    createWebGpuRenderer?: (options: Parameters<typeof createWebGpuVrmRenderer>[0]) => Promise<{
        renderer: RenderableSceneRenderer;
        selection: VrmRendererBackendSelection;
        actualBackend: VrmRendererActualBackend;
    }>;
};

/** 移行期間中のレガシー WebGLRenderer を現行寸法・ピクセル比で同期生成する。 */
export function createLegacySceneRenderer(canvasRoot: HTMLDivElement): {
    renderer: WebGLRenderer;
    backend: VrmRenderBackendKind;
} {
    const renderer = new WebGLRenderer({ alpha: true, antialias: true });
    renderer.setSize(
        positiveDimensionOrDefault(canvasRoot.clientWidth, window.innerWidth),
        positiveDimensionOrDefault(canvasRoot.clientHeight, window.innerHeight),
    );
    renderer.setPixelRatio(window.devicePixelRatio);
    return { renderer, backend: resolveSceneRendererBackend(renderer) };
}

/** 非同期の WebGPURenderer を生成・初期化し、完了時に描画器と実バックエンドを返す。 */
export async function initSceneWebGpuRenderer(options: VRMSceneOptions): Promise<{
    renderer: RenderableSceneRenderer;
    backend: VrmRenderBackendKind;
}> {
    const factory = options.createWebGpuRenderer ?? createWebGpuVrmRenderer;
    const initialized = await factory({
        page: options.rendererPage ?? "simple-vrm",
        forceWebGL: options.forceWebGL,
        width: positiveDimensionOrDefault(options.canvasRoot.clientWidth, window.innerWidth),
        height: positiveDimensionOrDefault(options.canvasRoot.clientHeight, window.innerHeight),
        pixelRatio: window.devicePixelRatio,
    });
    return { renderer: initialized.renderer, backend: initialized.actualBackend };
}

/** キャンバス配置・WebGL診断・XRボタンの登録をまとめ、破棄用解除関数一覧へ追加する。 */
export function attachRendererBindings(params: {
    renderer: RenderableSceneRenderer;
    backend: VrmRenderBackendKind;
    canvasRoot: HTMLDivElement;
    xrMode: boolean;
    xrSessionMode: XRSessionMode;
    onResize: () => void;
}): Array<() => void> {
    const cleanups: Array<() => void> = [
        mountRendererCanvas(params.renderer, params.canvasRoot, params.onResize),
    ];
    if (params.backend !== "webgpu") {
        cleanups.push(bindWebGlContextDiagnostics(params.renderer.domElement));
    }
    if (params.xrMode) {
        const concreteRenderer = params.renderer as VrmSceneRenderer; // reason: XRモードのVRButton生成は初期化成功後の具象描画器に対してのみ実行する。
        cleanups.push(mountStandardVrButton(concreteRenderer, params.xrSessionMode));
    }
    return cleanups;
}

/** キャンバス寸法が 0 以下のときにウィンドウ寸法へフォールバックする。 */
export function positiveDimensionOrDefault(value: number, defaultValue: number): number {
    return value > 0 ? value : defaultValue;
}

/** 親要素またはウィンドウから現在サイズとピクセル比を描画器・カメラへ適用する。 */
export function resizeVrmRenderer(
    renderer: Pick<VrmSceneRenderer, "domElement" | "setSize" | "setPixelRatio">,
    onAspectChange: (aspect: number) => void,
    fallbackParent?: HTMLElement,
): void {
    const parentElement = renderer.domElement.parentElement ?? fallbackParent;
    if (!parentElement) return;
    const width = positiveDimensionOrDefault(parentElement.clientWidth, window.innerWidth);
    const height = positiveDimensionOrDefault(parentElement.clientHeight, window.innerHeight);
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    onAspectChange(width / height);
}

/**
 * キャンバスを配置して `ResizeObserver` を購読し、破棄時に確実に回収できる解除関数を返す。
 * 破棄済みの描画器に属する要素だけを取り除き、再試行で新しく配置されたキャンバスは触らない。
 */
export function mountRendererCanvas(
    renderer: Pick<VrmSceneRenderer, "domElement" | "setSize" | "setPixelRatio">,
    canvasRoot: HTMLDivElement,
    onResize: () => void,
): () => void {
    const domElement = renderer.domElement;
    canvasRoot.appendChild(domElement);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
            onResize();
        });
        observer.observe(canvasRoot);
    }
    return () => {
        observer?.disconnect();
        if (domElement.parentElement === canvasRoot) {
            canvasRoot.removeChild(domElement);
        }
    };
}

/** WebGL コンテキスト喪失・復旧の診断リスナーを登録し、破棄用解除関数を返す。 */
export function bindWebGlContextDiagnostics(domElement: HTMLCanvasElement): () => void {
    const onLost = () => frontendLogger.diagnostic("webgl", "lost");
    const onRestored = () => frontendLogger.diagnostic("webgl", "restored");
    domElement.addEventListener("webglcontextlost", onLost);
    domElement.addEventListener("webglcontextrestored", onRestored);
    return () => {
        domElement.removeEventListener("webglcontextlost", onLost);
        domElement.removeEventListener("webglcontextrestored", onRestored);
    };
}

/** 従来 XR ページ用の VRButton を配置し、破棄時に DOM から取り除ける解除関数を返す。 */
export function mountStandardVrButton(
    renderer: VrmSceneRenderer,
    xrSessionMode: XRSessionMode,
): () => void {
    // WebGPURenderer も VRButton が参照する xr.setSession 契約を満たすため、境界でのみ型を揃える。
    const button = VRButton.createButton(
        renderer as unknown as WebGLRenderer, // reason: Three.js r187 の VRButton 型定義が WebGLRenderer 固定のため。
    );
    document.body.appendChild(button);
    renderer.xr.enabled = true;
    void checkWebXrSupport(xrSessionMode);
    return () => {
        const activeSession = renderer.xr.getSession?.();
        if (activeSession) {
            void activeSession.end().catch(() => undefined);
        }
        renderer.xr.enabled = false;
        button.remove();
    };
}

/** 描画器のアニメーションループを登録する。非同期登録の完了前に破棄された場合は即解除する。 */
export function startRendererAnimationLoop(
    renderer: Pick<RenderableSceneRenderer, "setAnimationLoop">,
    callback: () => void,
    isDisposed: () => boolean,
): Promise<void> {
    if (isDisposed()) return Promise.resolve();
    const result: unknown = renderer.setAnimationLoop(() => {
        if (isDisposed()) return;
        callback();
    });
    if (result && typeof result === "object" && "then" in result) {
        return Promise.resolve(result).then(() => {
            if (isDisposed()) {
                void renderer.setAnimationLoop(null);
            }
        });
    }
    return Promise.resolve();
}

/** `VrmSceneRenderer` の最小テスト互換用インタフェース判定（`render` と `setAnimationLoop`）。 */
export type RenderableSceneRenderer = {
    domElement: HTMLCanvasElement;
    xr: {
        enabled: boolean;
        isPresenting?: boolean;
        getSession?: () => XRSession | null;
        setSession?: (session: XRSession) => Promise<void>;
    };
    shadowMap: { enabled: boolean };
    outputColorSpace: string;
    info?: { render?: { calls?: number; drawCalls?: number; triangles?: number } };
    setSize: (width: number, height: number, updateStyle?: boolean) => void;
    setPixelRatio: (value: number) => void;
    getPixelRatio?: () => number;
    getDrawingBufferSize?: (target: Vector2) => Vector2;
    setAnimationLoop: (callback: ((time: number) => void) | null) => unknown;
    render: (scene: Scene, camera: Camera) => void;
    dispose?: () => void;
    getContext?: () => unknown;
    backend?: unknown;
    readonly isWebGPURenderer?: boolean;
};

/** 初期化済み描画器の実バックエンド種別を返す。 */
export function resolveSceneRendererBackend(
    renderer: Pick<RenderableSceneRenderer, "backend" | "getContext">,
): VrmRenderBackendKind {
    const backend = renderer.backend;
    if (backend && typeof backend === "object") {
        if ("isWebGPUBackend" in backend && backend.isWebGPUBackend === true) return "webgpu";
        if ("isWebGLBackend" in backend && backend.isWebGLBackend === true) return "webgl2";
    }
    const context = renderer.getContext?.();
    if (
        typeof WebGL2RenderingContext !== "undefined" &&
        context instanceof WebGL2RenderingContext
    ) {
        return "webgl2";
    }
    if (typeof WebGLRenderingContext !== "undefined" && context instanceof WebGLRenderingContext) {
        return "webgl1";
    }
    return "unknown";
}

async function checkWebXrSupport(xrSessionMode: XRSessionMode): Promise<void> {
    if ("xr" in navigator) {
        try {
            const isSupported = await navigator.xr?.isSessionSupported(xrSessionMode);
            if (isSupported) {
                frontendLogger.info("WebXR VR mode is supported.");
            } else {
                frontendLogger.info("WebXR VR mode is not supported.");
            }
        } catch (err) {
            frontendLogger.error("Failed to check WebXR support.", { error: err });
        }
    } else {
        frontendLogger.warn("WebXR API is not supported.");
    }
}
