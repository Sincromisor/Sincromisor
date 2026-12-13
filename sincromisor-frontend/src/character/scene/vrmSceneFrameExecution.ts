import { type Camera, GridHelper, Scene } from "three";
import { frontendLogger } from "../../shared/logging/appLogger";
import { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import { VRMCamera } from "./vrmCamera";
import { VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import { VRMLight } from "./vrmLight";
import { VrmRendererLossController, type VrmRendererLossState } from "./vrmRendererLossRecovery";
import { runMeasuredRenderFrame, type VrmRenderMetricsCollector } from "./vrmRenderMetrics";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import { stopRendererAnimationLoop } from "./vrmSceneIdlePause";
import {
    createVrmSceneQualityCoordinator,
    type VrmSceneQualityCoordinator,
} from "./vrmSceneQualityCoordinator";
import {
    attachRendererBindings,
    createSceneReadyPromise,
    initSceneWebGpuRenderer,
    type RenderableSceneRenderer,
    releaseSceneRenderer,
    type VRMSceneOptions,
} from "./vrmSceneRendererLifecycle";

/** 1フレームの環境→キャラクター→描画を、計測・品質判定の有無に応じて最小オーバーヘッドで実行する。 */
export function executeVrmSceneFrame(params: {
    renderer: RenderableSceneRenderer;
    scene: Scene;
    camera: Camera;
    renderMetrics?: VrmRenderMetricsCollector;
    updateScene: () => void;
    vrmCharacterManager: Pick<VRMCharacterManager, "update" | "getLatestLiveInputTiming">;
    onFrameStart?: (frameStartMs: number) => void;
    nowMs?: number;
}): void {
    const { renderer, scene, camera, renderMetrics, vrmCharacterManager, onFrameStart, nowMs } =
        params;
    const metricsEnabled = Boolean(renderMetrics?.isEnabled());
    if (!metricsEnabled && !onFrameStart) {
        params.updateScene();
        vrmCharacterManager.update(nowMs);
        renderer.render(scene, camera);
        return;
    }
    // 計測基盤の frameIntervalMs と自動品質制御の負荷判定が同一の performance.now() 時刻源を共有する。
    const frameStartMs = performance.now();
    if (metricsEnabled) {
        runMeasuredRenderFrame({
            collector: renderMetrics,
            renderer,
            frameStartMs,
            updateScene: params.updateScene,
            updateCharacter: () => vrmCharacterManager.update(nowMs),
            render: () => renderer.render(scene, camera),
            readLiveInput: () => vrmCharacterManager.getLatestLiveInputTiming?.(),
        });
    } else {
        params.updateScene();
        vrmCharacterManager.update(nowMs);
        renderer.render(scene, camera);
    }
    onFrameStart?.(frameStartMs);
}

/** 喪失した描画器を即時停止し、XRセッションの終了を確認したうえで資源を解放する。 */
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

/** `VRMScene` の基本シーングラフと品質制御（Scene・光源・室内効果・品質調停・VRM管理）を組み立てる。 */
export function createVrmSceneGraph(
    options: VRMSceneOptions,
    hooks?: {
        renderMetrics?: VrmRenderMetricsCollector;
        applyResolutionScale?: (scale: number) => void;
    },
): {
    scene: Scene;
    vrmLight: VRMLight;
    gridHelper: GridHelper;
    indoorEffects?: VrmIndoorSceneEffects;
    vrmCamera: VRMCamera;
    vrmCharacterManager: VRMCharacterManager;
    quality: VrmSceneQualityCoordinator;
} {
    const scene = new Scene();
    const vrmLight = new VRMLight();
    scene.add(vrmLight.light, vrmLight.ambientLight);
    const gridHelper = new GridHelper(10, 10);
    gridHelper.visible = !options.indoorScene;
    scene.add(gridHelper);
    const indoorEffects = options.indoorScene
        ? new VrmIndoorSceneEffects(scene, vrmLight)
        : undefined;
    const quality = createVrmSceneQualityCoordinator({
        options,
        indoorEffects,
        renderMetrics: hooks?.renderMetrics,
        applyResolutionScale: hooks?.applyResolutionScale,
    });
    const vrmCamera = new VRMCamera(options.characterControlLayer);
    const vrmCharacterManager = new VRMCharacterManager({
        diagnostics: options.diagnostics,
        scene,
        vrmCamera,
        vrmUrl: options.vrmUrl,
        retainVrmUrl: options.retainVrmUrl,
        preparePortrait: options.preparePortrait,
        loadSignal: options.loadSignal,
        onModelBounds: indoorEffects
            ? (vrm, bounds) => indoorEffects.fitModel(vrm, bounds)
            : undefined,
        onModelAdopted: (vrm) => quality.onModelAdopted(vrm),
        enableInitialUpperBodyFraming: options.enableInitialUpperBodyFraming,
    });
    indoorEffects?.setConversationScene("room");
    return { scene, vrmLight, gridHelper, indoorEffects, vrmCamera, vrmCharacterManager, quality };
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

/** `VRMScene` の初回描画器初期化・喪失復旧・準備完了Promise・破棄回収を一括で構成する。 */
export function setupVrmSceneLifecycle(params: {
    options: VRMSceneOptions;
    graph: ReturnType<typeof createVrmSceneGraph>;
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
}) {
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
        bindAdopted: (
            renderer: RenderableSceneRenderer,
            backend: VrmRenderBackendKind,
            emitReadyDiagnostic: boolean,
            hooks: {
                onResize: () => void;
                onXrSessionEnd: () => void;
                onRendererReady: (adopted: RenderableSceneRenderer) => void;
            },
        ) => {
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
        },
        dispose: (renderer: RenderableSceneRenderer | undefined, onDispose: () => void) => {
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

/** `VRMScene` の喪失監視・XR終了・再構築・ロールバックを束ねた復旧制御器を生成する。 */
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
