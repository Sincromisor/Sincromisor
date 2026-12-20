import type { Scene, Vector3 } from "three";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import { selectVrmFrameCamera } from "../lookingGlass/lookingGlassView";
import type { SincroPoseRetargetConfig } from "../retargeting/sincroPoseRetargeter";
import type { CharacterMotionTuning } from "../vrmCharacter/characterMotionConfig";
import type { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import type { ConversationSceneId, resolveConversationScene } from "./conversationScenes";
import type { VrmRenderQualityPreset } from "./vrmAdaptiveQualityTiers";
import type { VRMCamera } from "./vrmCamera";
import type { VrmContactShadow } from "./vrmContactShadow";
import { applySceneConversationSetting, type VrmIndoorSceneEffects } from "./vrmIndoorSceneEffects";
import type { VRMLight } from "./vrmLight";
import { VrmRenderMetricsCollector, type VrmRenderMetricsController } from "./vrmRenderMetrics";
import type { VrmRenderBackendKind } from "./vrmRenderMetricsStats";
import { applySceneResolutionScale, resolveSceneEffectivePixelRatio } from "./vrmRenderResolution";
import { executeVrmSceneFrame } from "./vrmSceneFrameExecution";
import { createVrmSceneGraph } from "./vrmSceneGraphBuilder";
import {
    applyCharacterVisibilityState,
    startOrPauseSceneLoop,
    stopRendererAnimationLoop,
} from "./vrmSceneIdlePause";
import { setupVrmSceneLifecycle, type VrmSceneLifecycleHandle } from "./vrmSceneLifecycleWiring";
import {
    type RenderableSceneRenderer,
    resizeVrmRenderer,
    type VRMSceneOptions,
} from "./vrmSceneRendererLifecycle";
import type { WindowEnvironment } from "./windowEnvironment";

export type { VRMSceneOptions };

/**
 * VRM表示ページの共通ベースシーン。
 * 描画器・キャンバス・ResizeObserver・VRButton・描画ループ・内部解像度・非表示休止の寿命を所有し、
 * 非同期描画器では初期化完了まで描画・XR開始・`render: ready` 診断を遅延させる。
 */
export class VRMScene {
    protected readonly scene: Scene;
    protected renderer?: RenderableSceneRenderer;
    private readonly canvasRoot: HTMLDivElement;
    private readonly indoorEffects?: VrmIndoorSceneEffects;
    /** 既存単体試験の直接注入との互換のためフィールド参照を残す。 */
    private readonly contactShadow?: VrmContactShadow;
    private standaloneScene?: { scene: ReturnType<typeof resolveConversationScene>; key?: string };
    private readonly vrmCharacterManager: VRMCharacterManager;
    private readonly vrmCamera: VRMCamera;
    protected readonly vrmLight: VRMLight;
    private readonly xrMode: boolean;
    private readonly renderMetrics = new VrmRenderMetricsCollector();
    private readonly lifecycle: VrmSceneLifecycleHandle;
    private detectedBackend: VrmRenderBackendKind = "unknown";
    private startRequested = false;
    private characterVisible = true;
    private pausedForHidden = false;
    private renderResolutionScale = 1;
    private loopRegistration?: Promise<void>;
    private disposed = false;
    private cleanups: Array<() => void> = [];

    constructor(options: VRMSceneOptions) {
        this.canvasRoot = options.canvasRoot;
        this.xrMode = options.xrMode ?? false;
        const graph = createVrmSceneGraph(options, {
            renderMetrics: this.renderMetrics,
            applyResolutionScale: (scale) => this.updateResolutionScale(scale, false),
        });
        this.scene = graph.scene;
        this.vrmLight = graph.vrmLight;
        this.indoorEffects = graph.indoorEffects;
        this.vrmCamera = graph.vrmCamera;
        this.vrmCharacterManager = graph.vrmCharacterManager;
        this.lifecycle = setupVrmSceneLifecycle({
            options,
            graph,
            cleanups: this.cleanups,
            getPixelRatio: () => this.getEffectivePixelRatio(),
            isDisposed: () => this.disposed,
            getLoopRegistration: () => this.loopRegistration,
            getRenderer: () => this.renderer,
            setRenderer: (r) => {
                this.renderer = r;
            },
            onBeforeTeardown: () => this.onBeforeRendererTeardown(),
            finalizeRenderer: (r, b, emitReady) => this.finalizeRenderer(r, b, emitReady),
            onResumeLoop: async (isRecovery) => {
                if (isRecovery) this.handleResize();
                if (!this.startRequested) return;
                await this.beginRenderLoop();
                if (isRecovery && this.xrMode) this.renderFrame();
            },
        });
    }
    /** 描画器の初期化成功と初回モデルの読込完了の両方を待つ。 */
    get ready(): Promise<void> {
        return this.lifecycle.ready;
    }
    /** 初期化完了後に実際に使用されている描画バックエンド種別を返す。 */
    get actualBackend(): VrmRenderBackendKind {
        return this.detectedBackend;
    }
    /** 開発・試験用の描画性能計測窓口を返す。未有効時は通常描画への負荷を抑える。 */
    get renderMetricsController(): VrmRenderMetricsController {
        return this.renderMetrics;
    }
    /** デバイス喪失後の自動復旧に失敗し、明示的な描画再試行が必要かを返す。 */
    needsRendererRecovery(): boolean {
        return this.lifecycle.lossController.needsRecovery();
    }
    /** デバイス喪失後の描画復旧が進行中かを返す。 */
    isRendererRecovering(): boolean {
        return this.lifecycle.lossController.isRecovering();
    }
    /** 稼働中の体験やモデルを維持したまま、喪失した描画器だけの再準備を再試行する。 */
    retryRendererRecovery(): Promise<boolean> {
        return this.lifecycle.lossController.retryRecovery();
    }
    /** 同じ描画資源を保ち、モデルとモデル固有制御だけを交換する。 */
    replaceVrm(url: string, signal?: AbortSignal): Promise<void> {
        return this.vrmCharacterManager.replaceVrm(url, signal);
    }
    /** 継続描画の予約とXR切替は描画器が所有し、初期化完了後かつ未破棄時のみ開始する。 */
    start(): void {
        if (this.disposed) return;
        this.startRequested = true;
        if (this.renderer) void this.beginRenderLoop();
    }
    /** 描画器・ResizeObserver・VRButton・DOM要素・モデルをすべて回収する。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.startRequested = false;
        const renderer = this.renderer;
        this.renderer = undefined;
        this.lifecycle.dispose(renderer, () => this.onDispose());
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
        this.lifecycle.bindAdopted(renderer, backend, emitReadyDiagnostic, {
            onResize: () => this.handleResize(),
            onXrSessionEnd: () => {
                this.handleResize();
                if (this.characterVisible === false) this.setCharacterVisible(false);
            },
            onRendererReady: (adopted) => this.onRendererReady(adopted),
        });
    }
    private beginRenderLoop(): Promise<void> {
        if (this.disposed || !this.renderer) return Promise.resolve();
        const activeRenderer = this.renderer;
        this.pausedForHidden = false;
        const { pausedForHidden, registration } = startOrPauseSceneLoop({
            characterVisible: this.characterVisible !== false,
            shouldPause: this.shouldPauseWhenCharacterHidden(),
            xrMode: this.xrMode,
            renderer: activeRenderer,
            scene: this.scene,
            camera: this.vrmCamera.camera,
            vrmCharacterManager: this.vrmCharacterManager,
            quality: this.lifecycle?.quality,
            isCurrent: () =>
                !this.disposed && !this.pausedForHidden && this.renderer === activeRenderer,
            renderFrame: (onFrameStart) => this.renderFrame(undefined, onFrameStart),
        });
        this.pausedForHidden = pausedForHidden;
        if (registration) this.loopRegistration = registration;
        return registration ?? Promise.resolve();
    }
    /** 環境→キャラクター→描画の順序を全入口で共有する。未指定時刻はキャラクター側で取得する。 */
    private renderFrame(nowMs?: number, onFrameStart?: (frameStartMs: number) => void): void {
        if (this.disposed || !this.renderer) return;
        executeVrmSceneFrame({
            renderer: this.renderer,
            scene: this.scene,
            camera: selectVrmFrameCamera(this.renderer.xr, this.vrmCamera),
            renderMetrics: this.renderMetrics,
            updateScene: () => this.updateScene(),
            vrmCharacterManager: this.vrmCharacterManager,
            onFrameStart,
            nowMs,
        });
    }
    private handleResize(): void {
        if (this.disposed || !this.renderer) return;
        resizeVrmRenderer(
            this.renderer,
            (a) => this.vrmCamera.updateAspect(a),
            this.canvasRoot,
            this.getEffectivePixelRatio(),
        );
    }
    /** 3D 内部解像度のスケール（0.5〜1.0）を設定し、リサイズ・XR終了後も維持する。OBSでは固定扱い。 */
    setRenderResolutionScale(scale: number): void {
        this.updateResolutionScale(scale, true);
    }
    /** 利用者設定の描画品質プリセット（`"auto"` / `"low-gpu"`）を反映する。変化がなければ維持する。 */
    setRenderQualityMode(mode: VrmRenderQualityPreset): void {
        this.lifecycle?.quality.applySettingsQualityPreset(mode);
    }
    private updateResolutionScale(scale: number, manual: boolean): void {
        applySceneResolutionScale(
            this.lifecycle?.quality,
            this.renderResolutionScale,
            scale,
            manual,
            this.renderer?.getPixelRatio?.(),
            (next) => {
                this.renderResolutionScale = next;
                this.handleResize();
            },
        );
    }
    /** 現在の端末ピクセル比・上限・解像度スケールから 3D 描画用の実効ピクセル比を返す。OBS固定時は端末DPRを維持する。 */
    getEffectivePixelRatio(): number {
        return resolveSceneEffectivePixelRatio(
            this.lifecycle?.quality,
            this.renderResolutionScale ?? 1,
        );
    }
    protected onRendererReady(_renderer: RenderableSceneRenderer): void {}
    protected async onBeforeRendererTeardown(): Promise<void> {}
    protected onDispose(): void {}
    protected updateScene(): void {}
    protected shouldPauseWhenCharacterHidden(): boolean {
        return !this.xrMode && !this.renderer?.xr?.isPresenting;
    }
    protected setCameraPitchCompensationDeg(deg: number): void {
        this.vrmCamera.setPitchCompensationDeg(deg);
    }
    protected setCameraViewPose(target: Vector3, pos: Vector3): void {
        this.vrmCamera.setViewPose(target, pos);
    }
    protected refreshCameraInteractionBindings(): void {
        this.vrmCamera.refreshInteractionBindings();
    }
    protected refreshRendererLayout(): void {
        this.handleResize();
    }
    protected setGridHelperVisible(visible: boolean): void {
        this.lifecycle.setGridHelperVisible(visible);
    }
    /** キャラクター可視状態を切り替え、通常画面では非表示中の更新・描画ループを休止する。 */
    setCharacterVisible(visible: boolean): void {
        const wasVisible = this.characterVisible !== false;
        this.characterVisible = visible;
        this.pausedForHidden = applyCharacterVisibilityState({
            wasVisible,
            visible,
            pausedForHidden: Boolean(this.pausedForHidden),
            shouldPause: this.shouldPauseWhenCharacterHidden(),
            renderer: this.renderer,
            startRequested: Boolean(this.startRequested),
            scene: this.scene,
            camera: this.vrmCamera?.camera,
            vrmCharacterManager: this.vrmCharacterManager,
            indoorEffects: this.indoorEffects,
            contactShadow: this.contactShadow,
            quality: this.lifecycle?.quality,
            resumeLoop: () => void this.beginRenderLoop(),
        });
    }
    /** 通常ページの定義を表示中の光源と床影へ反映する。人物の表示状態は別に保持する。 */
    setConversationScene(id: ConversationSceneId, environment?: WindowEnvironment): void {
        this.standaloneScene = applySceneConversationSetting({
            id,
            environment,
            indoorEffects: this.indoorEffects,
            quality: this.lifecycle?.quality,
            scene: this.scene,
            vrmLight: this.vrmLight,
            contactShadow: this.contactShadow,
            standalone: this.standaloneScene,
        });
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
    /** 再生・単発描画では入口で確定したミリ秒時刻をそのまま渡す。休止中や未開始時は内部 rAF を残さない。 */
    renderOnce(nowMs: number = performance.now()): void {
        this.renderFrame(nowMs);
        if ((this.pausedForHidden || !this.startRequested) && this.renderer)
            stopRendererAnimationLoop(this.renderer);
    }
}
