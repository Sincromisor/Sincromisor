import type { ArrayCamera, Camera, Scene, Vector2, WebGLRenderer } from "three";
import { VRButton } from "three/addons/webxr/VRButton.js";
import type { WebGPURenderer } from "three/webgpu";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { VRMDiagnostics } from "../vrmCharacter/vrmDiagnostics";
import type { PrepareVrmPortrait } from "../vrmCharacter/vrmPortraitImage";
import {
    createWebGpuVrmRenderer,
    type VrmRendererActualBackend,
    type VrmRendererBackendSelection,
    type VrmRendererPageKind,
} from "./vrmRendererBackend";
import type { RendererDeviceLossInfo, VrmRendererLossState } from "./vrmRendererLossRecovery";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import { resolveEffectiveRenderPixelRatio } from "./vrmRenderResolution";
import { stopRendererAnimationLoop } from "./vrmSceneIdlePause";

/** VRMScene が使用する統一描画器型。 */
export type VrmSceneRenderer = WebGPURenderer;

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
    rendererPage?: VrmRendererPageKind;
    forceWebGL?: boolean;
    /** 描画デバイス喪失・復旧・再試行失敗の状態変化通知。 */
    onRendererLossStateChange?: (state: VrmRendererLossState) => void;
    /** 単体試験で非同期描画器初期化を制御するための任意のDI口。 */
    createWebGpuRenderer?: (options: Parameters<typeof createWebGpuVrmRenderer>[0]) => Promise<{
        renderer: RenderableSceneRenderer;
        selection: VrmRendererBackendSelection;
        actualBackend: VrmRendererActualBackend;
    }>;
};

/** 非同期の WebGPURenderer を生成・初期化し、完了時に描画器と実バックエンドを返す。 */
export async function initSceneWebGpuRenderer(
    options: VRMSceneOptions,
    pixelRatio: number = resolveEffectiveRenderPixelRatio({}),
): Promise<{
    renderer: RenderableSceneRenderer;
    backend: VrmRenderBackendKind;
}> {
    const factory = options.createWebGpuRenderer ?? createWebGpuVrmRenderer;
    const initialized = await factory({
        page: options.rendererPage ?? "simple-vrm",
        forceWebGL: options.forceWebGL,
        width: positiveDimensionOrDefault(options.canvasRoot.clientWidth, window.innerWidth),
        height: positiveDimensionOrDefault(options.canvasRoot.clientHeight, window.innerHeight),
        pixelRatio,
    });
    return { renderer: initialized.renderer, backend: initialized.actualBackend };
}

/** キャンバス配置・XR終了時のレイアウト復元・XRボタンの登録をまとめ、破棄用解除関数一覧へ追加する。 */
export function attachRendererBindings(params: {
    renderer: RenderableSceneRenderer;
    canvasRoot: HTMLDivElement;
    xrMode: boolean;
    xrSessionMode: XRSessionMode;
    onResize: () => void;
    onXrSessionEnd?: () => void;
}): Array<() => void> {
    const cleanups: Array<() => void> = [
        mountRendererCanvas(params.renderer, params.canvasRoot, params.onResize),
    ];
    // 標準 WebXR 提示中はリサイズやスケール変更・非表示休止を保留するため、終了時に最新状態を反映する。
    const xr = params.renderer.xr;
    if (typeof xr.addEventListener === "function") {
        const handleSessionEnd = () => (params.onXrSessionEnd ?? params.onResize)();
        xr.addEventListener("sessionend", handleSessionEnd);
        cleanups.push(() => {
            xr.removeEventListener?.("sessionend", handleSessionEnd);
        });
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

/** 親要素またはウィンドウから現在サイズと実効ピクセル比を描画器・カメラへ適用する。XR提示中はThree.jsへ委ねる。 */
export function resizeVrmRenderer(
    renderer: Pick<RenderableSceneRenderer, "domElement" | "setSize" | "setPixelRatio" | "xr">,
    onAspectChange: (aspect: number) => void,
    fallbackParent?: HTMLElement,
    pixelRatio: number = resolveEffectiveRenderPixelRatio({}),
): void {
    if (renderer.xr?.isPresenting) return;
    const parentElement = renderer.domElement.parentElement ?? fallbackParent;
    if (!parentElement) return;
    const width = positiveDimensionOrDefault(parentElement.clientWidth, window.innerWidth);
    const height = positiveDimensionOrDefault(parentElement.clientHeight, window.innerHeight);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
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

/** 描画器に紐づく DOM / 購読 / ループ / GPU資源を一括で解放する。 */
export function releaseSceneRenderer(
    renderer: RenderableSceneRenderer | undefined,
    cleanups: Array<() => void>,
): void {
    for (const cleanup of cleanups.splice(0)) cleanup();
    if (!renderer) return;
    stopRendererAnimationLoop(renderer);
    renderer.dispose?.();
}

/** 描画器初期化・初回モデル読込・ループ登録の完了と破棄による即時中断を1つの Promise へ束ねる。 */
export function createSceneReadyPromise(params: {
    rendererReady: Promise<void>;
    modelReady: Promise<void>;
    getLoopRegistration: () => Promise<void> | undefined;
    isDisposed: () => boolean;
}): { ready: Promise<void>; rejectOnDispose: (error: unknown) => void } {
    let rejectOnDispose: (error: unknown) => void = () => {};
    const disposedPromise = new Promise<never>((_resolve, reject) => {
        rejectOnDispose = reject;
    });
    void disposedPromise.catch(() => undefined);
    const ready = Promise.race([
        Promise.all([params.rendererReady, params.modelReady]).then(async () => {
            const loop = params.getLoopRegistration();
            if (loop) await loop;
            if (params.isDisposed()) throw new DOMException("VRM scene disposed", "AbortError");
        }),
        disposedPromise,
    ]);
    void ready.catch(() => undefined);
    return { ready, rejectOnDispose };
}

/** 描画器のアニメーションループを登録する。非同期登録の完了前に破棄された場合は即解除する。 */
export function startRendererAnimationLoop(
    renderer: Pick<RenderableSceneRenderer, "setAnimationLoop">,
    callback: (timeMs?: number) => void,
    isDisposed: () => boolean,
): Promise<void> {
    if (isDisposed()) return Promise.resolve();
    const result: unknown = renderer.setAnimationLoop((timeMs) => {
        if (isDisposed()) return;
        callback(timeMs);
    });
    if (result && typeof result === "object" && "then" in result) {
        return Promise.resolve(result).then(() => {
            if (isDisposed()) {
                stopRendererAnimationLoop(renderer);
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
        getCamera?: () => ArrayCamera;
        getSession?: () => XRSession | null;
        setSession?: (session: XRSession) => Promise<void>;
        addEventListener?: (type: "sessionend", listener: () => void) => void;
        removeEventListener?: (type: "sessionend", listener: () => void) => void;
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
    onDeviceLost?: (info: RendererDeviceLossInfo) => void;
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
