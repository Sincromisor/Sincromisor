import { type GridHelper, type Scene, Vector2, Vector3 } from "three";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import type { SincroPoseRetargetConfig } from "../retargeting/sincroPoseRetargeter";
import type { CharacterMotionTuning } from "../vrmCharacter/characterMotionConfig";
import type { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import type { ConversationSceneId, resolveConversationScene } from "./conversationScenes";
import type { VRMCamera } from "./vrmCamera";
import type { VrmContactShadow } from "./vrmContactShadow";
import {
    applyStandaloneConversationScene,
    type VrmIndoorSceneEffects,
} from "./vrmIndoorSceneEffects";
import type { VRMLight } from "./vrmLight";
import type { VrmRendererLossController } from "./vrmRendererLossRecovery";
import { VrmRenderMetricsCollector, type VrmRenderMetricsController } from "./vrmRenderMetrics";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import {
    bindAdoptedSceneRenderer,
    createVrmSceneGraph,
    createVrmSceneLossController,
    executeVrmSceneFrame,
    initializeInitialSceneRenderer,
    registerBoundSceneAnimationLoop,
} from "./vrmSceneFrameExecution";
import {
    createSceneReadyPromise,
    type RenderableSceneRenderer,
    releaseSceneRenderer,
    resizeVrmRenderer,
    type VRMSceneOptions,
} from "./vrmSceneRendererLifecycle";
import type { WindowEnvironment } from "./windowEnvironment";

export type { VRMSceneOptions };

/**
 * VRM表示ページの共通ベースシーン。
 * 描画器・キャンバス・ResizeObserver・VRButton・描画ループの寿命を所有し、
 * 非同期描画器では初期化完了まで描画・XR開始・`render: ready` 診断を遅延させる。
 */
export class VRMScene {
    protected readonly scene: Scene;
    protected renderer?: RenderableSceneRenderer;
    private readonly canvasRoot: HTMLDivElement;
    private readonly indoorEffects?: VrmIndoorSceneEffects;
    /** 既存単体試験の直接注入との互換のためフィールド参照を残す。 */
    private readonly contactShadow?: VrmContactShadow;
    private conversationScene?: ReturnType<typeof resolveConversationScene>;
    private windowLightKey?: string;
    private readonly gridHelper: GridHelper;
    private readonly vrmCharacterManager: VRMCharacterManager;
    private readonly vrmCamera: VRMCamera;
    protected readonly vrmLight: VRMLight;
    private readonly xrSessionMode: XRSessionMode = "immersive-vr";
    private readonly xrMode: boolean;
    private readonly renderMetrics = new VrmRenderMetricsCollector();
    private readonly metricsBufferSize = new Vector2();
    private readonly lossController: VrmRendererLossController<RenderableSceneRenderer>;
    private readonly rendererReady: Promise<void>;
    private readonly combinedReady: Promise<void>;
    private rejectOnDispose?: (error: unknown) => void;
    private detectedBackend: VrmRenderBackendKind = "unknown";
    private startRequested = false;
    private loopRegistration?: Promise<void>;
    private disposed = false;
    private cleanups: Array<() => void> = [];

    constructor(options: VRMSceneOptions) {
        this.canvasRoot = options.canvasRoot;
        this.xrMode = options.xrMode ?? false;
        this.lossController = createVrmSceneLossController({
            options,
            takeCurrentRenderer: () => {
                const current = this.renderer;
                this.renderer = undefined;
                return current;
            },
            cleanups: this.cleanups,
            onBeforeTeardown: () => this.onBeforeRendererTeardown(),
            finalizeRecovered: (renderer, backend) =>
                this.finalizeRenderer(renderer, backend, false),
            resumeAfterRecovery: async () => {
                this.vrmCamera.refreshInteractionBindings();
                this.handleResize();
                if (!this.startRequested) return;
                await this.beginRenderLoop();
                if (this.xrMode) this.renderFrame();
            },
            rollback: () => {
                releaseSceneRenderer(this.renderer, this.cleanups);
                this.renderer = undefined;
            },
            onStateChange: options.onRendererLossStateChange,
        });
        const graph = createVrmSceneGraph(options);
        this.scene = graph.scene;
        this.vrmLight = graph.vrmLight;
        this.gridHelper = graph.gridHelper;
        this.indoorEffects = graph.indoorEffects;
        this.vrmCamera = graph.vrmCamera;
        this.vrmCharacterManager = graph.vrmCharacterManager;
        this.rendererReady = initializeInitialSceneRenderer({
            options,
            isDisposed: () => this.disposed,
            onReady: async (renderer, backend) => {
                this.finalizeRenderer(renderer, backend);
                if (this.startRequested) await this.beginRenderLoop();
            },
        });
        const readyState = createSceneReadyPromise({
            rendererReady: this.rendererReady,
            modelReady: this.vrmCharacterManager.ready,
            getLoopRegistration: () => this.loopRegistration,
            isDisposed: () => this.disposed,
        });
        this.rejectOnDispose = readyState.rejectOnDispose;
        this.combinedReady = readyState.ready;
    }

    /** 描画器の初期化成功と初回モデルの読込完了の両方を待つ。 */
    get ready(): Promise<void> {
        return this.combinedReady;
    }
    /** 初期化完了後に実際に使用されている描画バックエンド種別を返す。 */
    get actualBackend(): VrmRenderBackendKind {
        return this.detectedBackend;
    }
    /** デバイス喪失後の自動復旧に失敗し、明示的な描画再試行が必要かを返す。 */
    needsRendererRecovery(): boolean {
        return this.lossController.needsRecovery();
    }
    /** デバイス喪失後の描画復旧が進行中かを返す。 */
    isRendererRecovering(): boolean {
        return this.lossController.isRecovering();
    }
    /** 稼働中の体験やモデルを維持したまま、喪失した描画器だけの再準備を再試行する。 */
    retryRendererRecovery(): Promise<boolean> {
        return this.lossController.retryRecovery();
    }
    /** 同じ描画資源を保ち、モデルとモデル固有制御だけを交換する。 */
    replaceVrm(url: string, signal?: AbortSignal): Promise<void> {
        return this.vrmCharacterManager.replaceVrm(url, signal);
    }
    /** 開発・試験用の描画性能計測窓口を返す。未有効時は通常描画への負荷を抑える。 */
    get renderMetricsController(): VrmRenderMetricsController {
        return this.renderMetrics;
    }

    /** 継続描画の予約とXR切替は描画器が所有し、初期化完了後かつ未破棄時のみ開始する。 */
    start(): void {
        if (this.disposed) return;
        this.startRequested = true;
        if (!this.renderer) return;
        this.beginRenderLoop();
    }

    /** 描画器・ResizeObserver・VRButton・DOM要素・モデルをすべて回収する。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.startRequested = false;
        this.lossController.dispose();
        this.rejectOnDispose?.(new DOMException("VRM scene disposed", "AbortError"));
        this.rejectOnDispose = undefined;
        // XR セッション終了やシーン固有の後始末を描画器破棄より先に実行する。
        this.onDispose();
        releaseSceneRenderer(this.renderer, this.cleanups);
        this.renderer = undefined;
        this.vrmCamera.dispose?.();
        this.vrmCharacterManager.dispose();
    }

    private finalizeRenderer(
        renderer: RenderableSceneRenderer,
        backend: VrmRenderBackendKind,
        emitReadyDiagnostic = true,
    ): void {
        this.renderer = renderer;
        this.detectedBackend = backend;
        this.renderMetrics.setBackend(backend);
        this.indoorEffects?.attachRenderer(renderer);
        bindAdoptedSceneRenderer({
            renderer,
            backend,
            lossController: this.lossController,
            canvasRoot: this.canvasRoot,
            xrMode: this.xrMode,
            xrSessionMode: this.xrSessionMode,
            cleanups: this.cleanups,
            onResize: () => this.handleResize(),
            onRendererReady: (adopted) => this.onRendererReady(adopted),
            emitReadyDiagnostic,
        });
    }

    private beginRenderLoop(): Promise<void> {
        if (this.disposed || !this.renderer) return Promise.resolve();
        const activeRenderer = this.renderer;
        const registration = registerBoundSceneAnimationLoop({
            activeRenderer,
            isCurrent: () => !this.disposed && this.renderer === activeRenderer,
            onFrame: () => this.renderFrame(),
        });
        this.loopRegistration = registration;
        if (this.xrMode) this.vrmCharacterManager.characterPosition = new Vector3(0, 0, 0.0);
        else this.renderFrame();
        return registration;
    }

    /** 環境→キャラクター→描画の順序を全入口で共有する。未指定時刻はキャラクター側で取得する。 */
    private renderFrame(nowMs?: number): void {
        if (this.disposed || !this.renderer) return;
        executeVrmSceneFrame({
            renderer: this.renderer,
            scene: this.scene,
            camera: this.vrmCamera.camera,
            renderMetrics: this.renderMetrics,
            metricsBufferSize: this.metricsBufferSize,
            updateScene: () => this.updateScene(),
            updateCharacter: (ts) => this.vrmCharacterManager.update(ts),
            readLiveInput: () => this.vrmCharacterManager.getLatestLiveInputTiming?.(),
            nowMs,
        });
    }

    private handleResize(): void {
        if (this.disposed || !this.renderer) return;
        resizeVrmRenderer(
            this.renderer,
            (aspect) => this.vrmCamera.updateAspect(aspect),
            this.canvasRoot,
        );
    }

    /** 描画器・カメラ・レイアウト更新の派生シーン向け保護口。 */
    protected onRendererReady(_renderer: RenderableSceneRenderer): void {}
    protected async onBeforeRendererTeardown(): Promise<void> {}
    protected onDispose(): void {}
    protected updateScene(): void {}
    protected setCameraPitchCompensationDeg(deg: number): void {
        this.vrmCamera.setPitchCompensationDeg(deg);
    }
    protected setCameraViewPose(target: Vector3, cameraPosition: Vector3): void {
        this.vrmCamera.setViewPose(target, cameraPosition);
    }
    protected refreshCameraInteractionBindings(): void {
        this.vrmCamera.refreshInteractionBindings();
    }
    protected refreshRendererLayout(): void {
        this.handleResize();
    }
    protected setGridHelperVisible(visible: boolean): void {
        this.gridHelper.visible = visible;
    }

    setCharacterVisible(visible: boolean): void {
        this.vrmCharacterManager.setVisible(visible);
        this.indoorEffects?.setCharacterVisible(visible);
        if (this.contactShadow) this.contactShadow.visible = visible;
    }

    /** 通常ページの定義を表示中の光源と床影へ反映する。人物の表示状態は別に保持する。 */
    setConversationScene(id: ConversationSceneId, environment?: WindowEnvironment): void {
        if (this.indoorEffects) {
            this.indoorEffects.setConversationScene(id, environment);
            return;
        }
        if (!this.contactShadow) return;
        const applied = applyStandaloneConversationScene({
            id,
            environment,
            scene: this.scene,
            vrmLight: this.vrmLight,
            contactShadow: this.contactShadow,
            previousScene: this.conversationScene,
            previousKey: this.windowLightKey,
        });
        this.conversationScene = applied.scene;
        this.windowLightKey = applied.key;
    }

    setCharacterMotionTuning(tuning: Partial<CharacterMotionTuning>): void {
        this.vrmCharacterManager.setMotionTuning(tuning);
    }
    setSincroPoseRetargetConfig(config: Partial<SincroPoseRetargetConfig>): void {
        this.vrmCharacterManager.setSincroPoseRetargetConfig(config);
    }
    getAvatarMotionProfile(): AvatarMotionProfile | undefined {
        return this.vrmCharacterManager.getAvatarMotionProfile();
    }
    /** 再生・単発描画では入口で確定したミリ秒時刻を、そのままキャラクターへ渡す。 */
    renderOnce(nowMs: number = performance.now()): void {
        this.renderFrame(nowMs);
    }
}
