import { type Camera, GridHelper, Scene, type Vector2 } from "three";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { LiveInputTiming } from "../runtime/sincroMotionClock";
import { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import { VRMCamera } from "./vrmCamera";
import { VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import { VRMLight } from "./vrmLight";
import { VrmRendererLossController, type VrmRendererLossState } from "./vrmRendererLossRecovery";
import { runMeasuredRenderFrame, type VrmRenderMetricsCollector } from "./vrmRenderMetrics";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import {
    attachRendererBindings,
    initSceneWebGpuRenderer,
    type RenderableSceneRenderer,
    releaseSceneRenderer,
    startRendererAnimationLoop,
    type VRMSceneOptions,
} from "./vrmSceneRendererLifecycle";

/** 1フレームの環境→キャラクター→描画を、計測有無に応じて最小オーバーヘッドで実行する。 */
export function executeVrmSceneFrame(params: {
    renderer: RenderableSceneRenderer;
    scene: Scene;
    camera: Camera;
    renderMetrics?: VrmRenderMetricsCollector;
    metricsBufferSize: Vector2;
    updateScene: () => void;
    updateCharacter: (nowMs?: number) => void;
    readLiveInput: () => LiveInputTiming | undefined;
    nowMs?: number;
}): void {
    const { renderer, scene, camera, renderMetrics, nowMs } = params;
    if (!renderMetrics?.isEnabled()) {
        params.updateScene();
        params.updateCharacter(nowMs);
        renderer.render(scene, camera);
        return;
    }
    runMeasuredRenderFrame({
        collector: renderMetrics,
        renderer,
        bufferSizeTarget: params.metricsBufferSize,
        updateScene: params.updateScene,
        updateCharacter: () => params.updateCharacter(nowMs),
        render: () => renderer.render(scene, camera),
        readLiveInput: params.readLiveInput,
    });
}

/** 喪失した描画器を即時停止し、XRセッションの終了を確認したうえで資源を解放する。 */
export async function teardownLostSceneRenderer(params: {
    lostRenderer: RenderableSceneRenderer | undefined;
    cleanups: Array<() => void>;
    onBeforeTeardown: () => Promise<void>;
}): Promise<void> {
    const { lostRenderer, cleanups, onBeforeTeardown } = params;
    void lostRenderer?.setAnimationLoop(null);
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

/** 現行描画器に紐づくアニメーションループを登録し、交換済み旧描画器からの後着コールバックを遮断する。 */
export function registerBoundSceneAnimationLoop(params: {
    activeRenderer: RenderableSceneRenderer;
    isCurrent: () => boolean;
    onFrame: () => void;
}): Promise<void> {
    const registration = startRendererAnimationLoop(
        params.activeRenderer,
        () => {
            if (!params.isCurrent()) return;
            params.onFrame();
        },
        () => !params.isCurrent(),
    );
    // モデル読込失敗と並行して登録が失敗しても未処理拒否を残さない。
    void registration.catch(() => undefined);
    return registration;
}

/** `VRMScene` の基本シーングラフ（Scene・光源・グリッド・室内効果・カメラ・VRM管理）を組み立てる。 */
export function createVrmSceneGraph(options: VRMSceneOptions): {
    scene: Scene;
    vrmLight: VRMLight;
    gridHelper: GridHelper;
    indoorEffects?: VrmIndoorSceneEffects;
    vrmCamera: VRMCamera;
    vrmCharacterManager: VRMCharacterManager;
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
        enableInitialUpperBodyFraming: options.enableInitialUpperBodyFraming,
    });
    indoorEffects?.setConversationScene("room");
    return { scene, vrmLight, gridHelper, indoorEffects, vrmCamera, vrmCharacterManager };
}

/** 初回 WebGPURenderer を非同期初期化し、完了時に未破棄であれば採用と必要に応じたループ開始を行う。 */
export async function initializeInitialSceneRenderer(params: {
    options: VRMSceneOptions;
    isDisposed: () => boolean;
    onReady: (renderer: RenderableSceneRenderer, backend: VrmRenderBackendKind) => Promise<void>;
}): Promise<void> {
    const initialized = await initSceneWebGpuRenderer(params.options);
    if (params.isDisposed()) {
        initialized.renderer.dispose?.();
        return;
    }
    await params.onReady(initialized.renderer, initialized.backend);
}

/** 採用した描画器へ喪失監視・DOM配置・XRボタンを接続し、初回採用時のみ ready 診断を出す。 */
export function bindAdoptedSceneRenderer(params: {
    renderer: RenderableSceneRenderer;
    backend: VrmRenderBackendKind;
    lossController: VrmRendererLossController<RenderableSceneRenderer>;
    canvasRoot: HTMLDivElement;
    xrMode: boolean;
    xrSessionMode: XRSessionMode;
    cleanups: Array<() => void>;
    onResize: () => void;
    onRendererReady: (renderer: RenderableSceneRenderer) => void;
    emitReadyDiagnostic: boolean;
}): void {
    params.cleanups.push(
        params.lossController.bindRenderer(params.renderer, params.backend),
        ...attachRendererBindings({
            renderer: params.renderer,
            canvasRoot: params.canvasRoot,
            xrMode: params.xrMode,
            xrSessionMode: params.xrSessionMode,
            onResize: params.onResize,
        }),
    );
    params.onRendererReady(params.renderer);
    if (params.emitReadyDiagnostic) frontendLogger.diagnostic("render", "ready");
}

/** `VRMScene` の喪失監視・XR終了・再構築・ロールバックを束ねた復旧制御器を生成する。 */
export function createVrmSceneLossController(params: {
    options: VRMSceneOptions;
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
        createReplacementRenderer: () => initSceneWebGpuRenderer(params.options),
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
