/**
 * `VRMScene` の初回描画器初期化・デバイス喪失復旧・準備完了 Promise・破棄回収を配線する。
 * フレーム実行（`vrmSceneFrameExecution`）とシーングラフ構築（`vrmSceneGraphBuilder`）から分離している。
 */
import { frontendLogger } from "../../shared/logging/appLogger";
import { VrmRendererLossController, type VrmRendererLossState } from "./vrmRendererLossRecovery";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import type { VrmSceneGraph } from "./vrmSceneGraphBuilder";
import { stopRendererAnimationLoop } from "./vrmSceneIdlePause";
import type { VrmSceneQualityCoordinator } from "./vrmSceneQualityCoordinator";
import {
    attachRendererBindings,
    createSceneReadyPromise,
    initSceneWebGpuRenderer,
    type RenderableSceneRenderer,
    releaseSceneRenderer,
    type VRMSceneOptions,
} from "./vrmSceneRendererLifecycle";

/** 採用済み描画器へ DOM・XR・喪失監視バインディングを接続する際のコールバック群。 */
export type VrmAdoptedRendererHooks = {
    onResize: () => void;
    onXrSessionEnd: () => void;
    onRendererReady: (adopted: RenderableSceneRenderer) => void;
};

/** `setupVrmSceneLifecycle` が `VRMScene` へ公開するライフサイクル操作ハンドル。 */
export type VrmSceneLifecycleHandle = {
    lossController: VrmRendererLossController<RenderableSceneRenderer>;
    ready: Promise<void>;
    quality: VrmSceneQualityCoordinator;
    setGridHelperVisible: (visible: boolean) => void;
    bindAdopted: (
        renderer: RenderableSceneRenderer,
        backend: VrmRenderBackendKind,
        emitReadyDiagnostic: boolean,
        hooks: VrmAdoptedRendererHooks,
    ) => void;
    dispose: (renderer: RenderableSceneRenderer | undefined, onDispose: () => void) => void;
};

/** `setupVrmSceneLifecycle` へ渡す描画器所有アクセスと復旧・再開コールバック。 */
export type VrmSceneLifecycleParams = {
    options: VRMSceneOptions;
    graph: VrmSceneGraph;
    cleanups: Array<() => void>;
    getPixelRatio: () => number;
    isDisposed: () => boolean;
    getLoopRegistration: () => Promise<void> | undefined;
    getRenderer: () => RenderableSceneRenderer | undefined;
    setRenderer: (renderer: RenderableSceneRenderer | undefined) => void;
    onBeforeTeardown: () => Promise<void>;
    finalizeRenderer: (
        renderer: RenderableSceneRenderer,
        backend: VrmRenderBackendKind,
        emitReadyDiagnostic: boolean,
    ) => void;
    onResumeLoop: (isRecovery: boolean) => Promise<void>;
};

/** 喪失した描画器を即時停止し、XR セッションの終了を確認したうえで資源を解放する。 */
export async function teardownLostSceneRenderer(params: {
    lostRenderer: RenderableSceneRenderer | undefined;
    cleanups: Array<() => void>;
    onBeforeTeardown: () => Promise<void>;
}): Promise<void> {
    const { lostRenderer, cleanups, onBeforeTeardown } = params;
    if (lostRenderer) stopRendererAnimationLoop(lostRenderer);
    await onBeforeTeardown();
    const activeSession = lostRenderer?.xr.getSession?.();
    if (activeSession) await activeSession.end();
    releaseSceneRenderer(lostRenderer, cleanups);
}

/** 復旧候補の描画器をシーンへ採用し、途中失敗時は残骸を残さず解放して呼び出し元へ返す。 */
export async function adoptRecoveredSceneRenderer(params: {
    renderer: RenderableSceneRenderer;
    backend: VrmRenderBackendKind;
    finalize: (renderer: RenderableSceneRenderer, backend: VrmRenderBackendKind) => void;
    afterFinalize: () => Promise<void>;
    rollback: () => void;
}): Promise<void> {
    try {
        params.finalize(params.renderer, params.backend);
        await params.afterFinalize();
    } catch (error) {
        params.rollback();
        throw error;
    }
}

/** 初回 WebGPURenderer を非同期初期化し、完了時に未破棄であれば採用と必要に応じたループ開始を行う。 */
export async function initializeInitialSceneRenderer(params: {
    options: VRMSceneOptions;
    getPixelRatio: () => number;
    isDisposed: () => boolean;
    onReady: (renderer: RenderableSceneRenderer, backend: VrmRenderBackendKind) => Promise<void>;
}): Promise<void> {
    const initialized = await initSceneWebGpuRenderer(params.options, params.getPixelRatio());
    if (params.isDisposed()) {
        initialized.renderer.dispose?.();
        return;
    }
    await params.onReady(initialized.renderer, initialized.backend);
}

/** `VRMScene` の喪失監視・XR 終了・再構築・ロールバックを束ねた復旧制御器を生成する。 */
export function createVrmSceneLossController(params: {
    options: VRMSceneOptions;
    getPixelRatio: () => number;
    takeCurrentRenderer: () => RenderableSceneRenderer | undefined;
    cleanups: Array<() => void>;
    onBeforeTeardown: () => Promise<void>;
    finalizeRecovered: (renderer: RenderableSceneRenderer, backend: VrmRenderBackendKind) => void;
    resumeAfterRecovery: () => Promise<void>;
    rollback: () => void;
    onStateChange?: (state: VrmRendererLossState) => void;
}): VrmRendererLossController<RenderableSceneRenderer> {
    return new VrmRendererLossController({
        teardownLostRenderer: () =>
            teardownLostSceneRenderer({
                lostRenderer: params.takeCurrentRenderer(),
                cleanups: params.cleanups,
                onBeforeTeardown: params.onBeforeTeardown,
            }),
        createReplacementRenderer: () =>
            initSceneWebGpuRenderer(params.options, params.getPixelRatio()),
        adoptRecoveredRenderer: (renderer, backend) =>
            adoptRecoveredSceneRenderer({
                renderer,
                backend,
                finalize: params.finalizeRecovered,
                afterFinalize: params.resumeAfterRecovery,
                rollback: params.rollback,
            }),
        onStateChange: params.onStateChange,
    });
}

function createAdoptedRendererBinder(
    params: Pick<VrmSceneLifecycleParams, "options" | "graph" | "cleanups">,
    lossController: VrmRendererLossController<RenderableSceneRenderer>,
): VrmSceneLifecycleHandle["bindAdopted"] {
    return (renderer, backend, emitReadyDiagnostic, hooks) => {
        params.cleanups.push(
            lossController.bindRenderer(renderer, backend),
            ...attachRendererBindings({
                renderer,
                canvasRoot: params.options.canvasRoot,
                xrMode: params.options.xrMode ?? false,
                xrSessionMode: "immersive-vr",
                onResize: hooks.onResize,
                onXrSessionEnd: () => {
                    params.graph.quality.resetEvaluation();
                    hooks.onXrSessionEnd();
                },
            }),
        );
        hooks.onRendererReady(renderer);
        if (emitReadyDiagnostic) frontendLogger.diagnostic("render", "ready");
    };
}

/** `VRMScene` の初回描画器初期化・喪失復旧・準備完了 Promise・破棄回収を一括で構成する。 */
export function setupVrmSceneLifecycle(params: VrmSceneLifecycleParams): VrmSceneLifecycleHandle {
    const lossController = createVrmSceneLossController({
        options: params.options,
        getPixelRatio: params.getPixelRatio,
        takeCurrentRenderer: () => {
            const current = params.getRenderer();
            params.setRenderer(undefined);
            return current;
        },
        cleanups: params.cleanups,
        onBeforeTeardown: params.onBeforeTeardown,
        finalizeRecovered: (r, b) => params.finalizeRenderer(r, b, false),
        resumeAfterRecovery: async () => {
            params.graph.vrmCamera.refreshInteractionBindings();
            params.graph.quality.resetEvaluation();
            await params.onResumeLoop(true);
        },
        rollback: () => {
            releaseSceneRenderer(params.getRenderer(), params.cleanups);
            params.setRenderer(undefined);
        },
        onStateChange: params.options.onRendererLossStateChange,
    });
    const rendererReady = initializeInitialSceneRenderer({
        options: params.options,
        getPixelRatio: params.getPixelRatio,
        isDisposed: params.isDisposed,
        onReady: async (renderer, backend) => {
            params.finalizeRenderer(renderer, backend, true);
            await params.onResumeLoop(false);
        },
    });
    const { ready, rejectOnDispose } = createSceneReadyPromise({
        rendererReady,
        modelReady: params.graph.vrmCharacterManager.ready,
        getLoopRegistration: params.getLoopRegistration,
        isDisposed: params.isDisposed,
    });
    return {
        lossController,
        ready,
        quality: params.graph.quality,
        setGridHelperVisible: (visible: boolean) => {
            params.graph.gridHelper.visible = visible;
        },
        bindAdopted: createAdoptedRendererBinder(params, lossController),
        dispose: (renderer, onDispose) => {
            lossController.dispose();
            rejectOnDispose(new DOMException("VRM scene disposed", "AbortError"));
            // XR セッション終了やシーン固有の後始末を描画器破棄より先に実行する。
            onDispose();
            params.graph.quality.dispose();
            releaseSceneRenderer(renderer, params.cleanups);
            params.graph.vrmCamera.dispose?.();
            params.graph.vrmCharacterManager.dispose();
        },
    };
}
