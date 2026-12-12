import { GridHelper, Scene, Vector2, Vector3 } from "three";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import type { SincroPoseRetargetConfig } from "../retargeting/sincroPoseRetargeter";
import type { CharacterMotionTuning } from "../vrmCharacter/characterMotionConfig";
import { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import type { ConversationSceneId, resolveConversationScene } from "./conversationScenes";
import { VRMCamera } from "./vrmCamera";
import type { VrmContactShadow } from "./vrmContactShadow";
import { applyStandaloneConversationScene, VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import { VRMLight } from "./vrmLight";
import {
    runMeasuredRenderFrame,
    VrmRenderMetricsCollector,
    type VrmRenderMetricsController,
} from "./vrmRenderMetrics";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import {
    attachRendererBindings,
    createLegacySceneRenderer,
    initSceneWebGpuRenderer,
    type RenderableSceneRenderer,
    resizeVrmRenderer,
    startRendererAnimationLoop,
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
        this.scene = new Scene();
        this.vrmLight = new VRMLight();
        this.scene.add(this.vrmLight.light, this.vrmLight.ambientLight);
        this.gridHelper = new GridHelper(10, 10);
        this.gridHelper.visible = !options.indoorScene;
        this.scene.add(this.gridHelper);
        if (options.indoorScene) {
            this.indoorEffects = new VrmIndoorSceneEffects(this.scene, this.vrmLight);
        }
        const rendererMode = options.rendererMode ?? "legacy";
        const materialMode =
            options.materialMode ?? (rendererMode === "webgpu" ? "node" : "standard");
        this.vrmCamera = new VRMCamera(options.characterControlLayer);
        this.vrmCharacterManager = new VRMCharacterManager({
            diagnostics: options.diagnostics,
            scene: this.scene,
            vrmCamera: this.vrmCamera,
            vrmUrl: options.vrmUrl,
            retainVrmUrl: options.retainVrmUrl,
            preparePortrait: options.preparePortrait,
            loadSignal: options.loadSignal,
            materialMode,
            onModelBounds: this.indoorEffects
                ? (vrm, bounds) => this.indoorEffects?.fitModel(vrm, bounds)
                : undefined,
            enableInitialUpperBodyFraming: options.enableInitialUpperBodyFraming,
        });
        if (rendererMode === "webgpu") {
            this.indoorEffects?.setConversationScene("room");
            this.rendererReady = this.initializeWebGpuRenderer(options);
        } else {
            const legacy = createLegacySceneRenderer(options.canvasRoot);
            this.finalizeRenderer(legacy.renderer, legacy.backend);
            this.indoorEffects?.setConversationScene("room");
            this.rendererReady = Promise.resolve();
        }
        const disposedPromise = new Promise<never>((_resolve, reject) => {
            this.rejectOnDispose = reject;
        });
        void disposedPromise.catch(() => undefined);
        this.combinedReady = Promise.race([
            Promise.all([this.rendererReady, this.vrmCharacterManager.ready]).then(async () => {
                if (this.loopRegistration) await this.loopRegistration;
                if (this.disposed) throw new DOMException("VRM scene disposed", "AbortError");
            }),
            disposedPromise,
        ]);
        void this.combinedReady.catch(() => undefined);
    }

    /** 描画器の初期化成功と初回モデルの読込完了の両方を待つ。 */
    get ready(): Promise<void> {
        return this.combinedReady;
    }

    /** 初期化完了後に実際に使用されている描画バックエンド種別を返す。 */
    get actualBackend(): VrmRenderBackendKind {
        return this.detectedBackend;
    }

    /** 同じ描画資源を保ち、モデルとモデル固有制御だけを交換する。 */
    replaceVrm(url: string, signal?: AbortSignal): Promise<void> {
        return this.vrmCharacterManager.replaceVrm(url, signal);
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
        this.rejectOnDispose?.(new DOMException("VRM scene disposed", "AbortError"));
        this.rejectOnDispose = undefined;
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        // XR セッション終了やシーン固有の後始末を描画器破棄より先に実行する。
        this.onDispose();
        if (this.renderer) {
            void this.renderer.setAnimationLoop(null);
            this.renderer.dispose?.();
            this.renderer = undefined;
        }
        this.vrmCamera.dispose?.();
        this.vrmCharacterManager.dispose();
    }

    /** 開発・試験用の描画性能計測窓口を返す。未有効時は通常描画への負荷を抑える。 */
    get renderMetricsController(): VrmRenderMetricsController {
        return this.renderMetrics;
    }

    private async initializeWebGpuRenderer(options: VRMSceneOptions): Promise<void> {
        const initialized = await initSceneWebGpuRenderer(options);
        if (this.disposed) {
            initialized.renderer.dispose?.();
            return;
        }
        this.finalizeRenderer(initialized.renderer, initialized.backend);
        if (this.startRequested) {
            await this.beginRenderLoop();
        }
    }

    private finalizeRenderer(
        renderer: RenderableSceneRenderer,
        backend: VrmRenderBackendKind,
    ): void {
        this.renderer = renderer;
        this.detectedBackend = backend;
        this.renderMetrics.setBackend(backend);
        this.indoorEffects?.attachRenderer(renderer);
        this.cleanups.push(
            ...attachRendererBindings({
                renderer,
                backend,
                canvasRoot: this.canvasRoot,
                xrMode: this.xrMode,
                xrSessionMode: this.xrSessionMode,
                onResize: () => this.handleResize(),
            }),
        );
        this.onRendererReady(renderer);
        frontendLogger.diagnostic("render", "ready");
    }

    private beginRenderLoop(): Promise<void> {
        if (this.disposed || !this.renderer) return Promise.resolve();
        if (this.loopRegistration) return this.loopRegistration;
        const registration = startRendererAnimationLoop(
            this.renderer,
            () => this.renderFrame(),
            () => this.disposed,
        );
        // モデル読込失敗と並行して登録が失敗しても未処理拒否を残さない。
        void registration.catch(() => undefined);
        this.loopRegistration = registration;
        if (this.xrMode) this.vrmCharacterManager.characterPosition = new Vector3(0, 0, 0.0);
        else this.renderFrame();
        return registration;
    }

    /** 環境→キャラクター→描画の順序を全入口で共有する。未指定時刻はキャラクター側で取得する。 */
    private renderFrame(nowMs?: number): void {
        if (this.disposed || !this.renderer) return;
        const activeRenderer = this.renderer;
        if (!this.renderMetrics?.isEnabled()) {
            this.updateScene();
            this.vrmCharacterManager.update(nowMs);
            activeRenderer.render(this.scene, this.vrmCamera.camera);
            return;
        }
        runMeasuredRenderFrame({
            collector: this.renderMetrics,
            renderer: activeRenderer,
            bufferSizeTarget: this.metricsBufferSize,
            updateScene: () => this.updateScene(),
            updateCharacter: () => this.vrmCharacterManager.update(nowMs),
            render: () => activeRenderer.render(this.scene, this.vrmCamera.camera),
            readLiveInput: () => this.vrmCharacterManager.getLatestLiveInputTiming?.(),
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

    protected onRendererReady(_renderer: RenderableSceneRenderer): void {}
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
