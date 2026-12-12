import { GridHelper, Scene, Vector2, Vector3, WebGLRenderer } from "three";
import { VRButton } from "three/addons/webxr/VRButton.js";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import type { SincroPoseRetargetConfig } from "../retargeting/sincroPoseRetargeter";
import type { CharacterMotionTuning } from "../vrmCharacter/characterMotionConfig";
import { VRMCharacterManager } from "../vrmCharacter/vrmCharacterManager";
import type { VRMDiagnostics } from "../vrmCharacter/vrmDiagnostics";
import type { PrepareVrmPortrait } from "../vrmCharacter/vrmPortraitImage";
import { type ConversationSceneId, resolveConversationScene } from "./conversationScenes";
import { VRMCamera } from "./vrmCamera";
import { VrmContactShadow } from "./vrmContactShadow";
import { VrmFaceShading } from "./vrmFaceShading";
import { VRMLight } from "./vrmLight";
import {
    runMeasuredRenderFrame,
    VrmRenderMetricsCollector,
    type VrmRenderMetricsController,
} from "./vrmRenderMetrics";
import { VrmUpperBodyShadows } from "./vrmUpperBodyShadows";

import type { WindowEnvironment } from "./windowEnvironment";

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
};

// VRM表示ページの共通ベースシーン。
// キャラクター・カメラ・ライト・renderer の基本構成をまとめ、派生クラスは updateScene() を上書きする。
export class VRMScene {
    protected readonly scene: Scene;
    protected readonly renderer: WebGLRenderer;
    private readonly contactShadow?: VrmContactShadow;
    private readonly faceShading?: VrmFaceShading;
    private readonly upperBodyShadows?: VrmUpperBodyShadows;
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

    constructor(options: VRMSceneOptions) {
        const xrMode = options.xrMode ?? false;
        this.scene = new Scene();
        this.vrmLight = new VRMLight();
        this.scene.add(this.vrmLight.light);
        this.scene.add(this.vrmLight.ambientLight);

        // 通常の室内には座標グリッドを表示しない。派生シーンは各ページで切り替える。
        this.gridHelper = new GridHelper(10, 10);
        this.gridHelper.visible = !options.indoorScene;
        this.scene.add(this.gridHelper);
        // アルファ付きキャンバスを背景と会話表示に重ねる。
        this.renderer = new WebGLRenderer({ alpha: true, antialias: true });
        if (options.indoorScene) {
            this.faceShading = new VrmFaceShading();
            this.upperBodyShadows = new VrmUpperBodyShadows(
                this.vrmLight.light,
                this.scene,
                this.renderer,
            );
            this.contactShadow = new VrmContactShadow();
            this.scene.add(this.contactShadow);
            this.setConversationScene("room");
        }
        // OrbitControls を含むカメラ設定は専用クラスへ分離し、ページ差分から独立させる。
        this.vrmCamera = new VRMCamera(options.characterControlLayer);
        // 各ページで共通のアイコン準備処理を、モデルの採用境界へ渡す。
        this.vrmCharacterManager = new VRMCharacterManager({
            diagnostics: options.diagnostics,
            scene: this.scene,
            vrmCamera: this.vrmCamera,
            vrmUrl: options.vrmUrl,
            retainVrmUrl: options.retainVrmUrl,
            preparePortrait: options.preparePortrait,
            loadSignal: options.loadSignal,
            onModelBounds: options.indoorScene
                ? (vrm, bounds) => {
                      this.contactShadow?.fitModel(vrm, bounds);
                      this.upperBodyShadows?.fitModel(vrm, bounds);
                      this.faceShading?.setModel(vrm);
                  }
                : undefined,
            enableInitialUpperBodyFraming: options.enableInitialUpperBodyFraming,
        });

        this.renderer.setSize(
            positiveDimensionOrDefault(options.canvasRoot.clientWidth, window.innerWidth),
            positiveDimensionOrDefault(options.canvasRoot.clientHeight, window.innerHeight),
        );
        this.renderer.setPixelRatio(window.devicePixelRatio);
        // 復旧処理はThree.jsに任せ、診断はコンテキストの状態だけを記録する。
        this.renderer.domElement.addEventListener("webglcontextlost", () =>
            frontendLogger.diagnostic("webgl", "lost"),
        );
        this.renderer.domElement.addEventListener("webglcontextrestored", () =>
            frontendLogger.diagnostic("webgl", "restored"),
        );
        frontendLogger.diagnostic("render", "ready");
        options.canvasRoot.appendChild(this.renderer.domElement);

        this.setupResizeHandler();

        this.xrMode = xrMode;

        if (xrMode) {
            document.body.appendChild(VRButton.createButton(this.renderer));
            this.renderer.xr.enabled = true;
            this.checkXRSupport();
        }
    }

    /** 初回モデルの読込・反映結果。シーンとレンダラーの寿命とは分離する。 */
    get ready(): Promise<void> {
        return this.vrmCharacterManager.ready;
    }

    /** 同じ描画資源を保ち、モデルとモデル固有制御だけを交換する。 */
    replaceVrm(url: string, signal?: AbortSignal): Promise<void> {
        return this.vrmCharacterManager.replaceVrm(url, signal);
    }

    /** 継続描画の予約とXR切替はレンダラーが所有し、通常起動だけ即時に初回描画する。 */
    start(): void {
        this.renderer.setAnimationLoop(() => {
            // 予約時刻は渡さず、環境更新後にキャラクター側で時刻を取得する。
            this.renderFrame();
        });
        if (this.xrMode) {
            this.vrmCharacterManager.characterPosition = new Vector3(0, 0, 0.0);
        } else {
            this.renderFrame();
        }
    }

    /** 開発・試験用の描画性能計測窓口を返す。未有効時は通常描画への負荷を抑える。 */
    get renderMetricsController(): VrmRenderMetricsController {
        return this.renderMetrics;
    }

    /** 環境→キャラクター→描画の順序を全入口で共有する。未指定時刻はキャラクター側で取得する。 */
    private renderFrame(nowMs?: number): void {
        // 計測未有効時はオブジェクトやクロージャを生成せず直接実行し、通常描画への負荷を抑える。
        if (!this.renderMetrics?.isEnabled()) {
            this.updateScene();
            this.vrmCharacterManager.update(nowMs);
            this.renderer.render(this.scene, this.vrmCamera.camera);
            return;
        }
        runMeasuredRenderFrame({
            collector: this.renderMetrics,
            renderer: this.renderer,
            bufferSizeTarget: this.metricsBufferSize,
            updateScene: () => this.updateScene(),
            updateCharacter: () => this.vrmCharacterManager.update(nowMs),
            render: () => this.renderer.render(this.scene, this.vrmCamera.camera),
            readLiveInput: () => this.vrmCharacterManager.getLatestLiveInputTiming?.(),
        });
    }

    private setupResizeHandler(): void {
        // canvas root サイズ変化に追従し、React UI の開閉/レイアウト変更時も破綻しにくくする。
        const resizeObserver = new ResizeObserver(() => {
            this.handleResize();
        });
        const parentElement = this.renderer.domElement.parentElement;
        if (!parentElement) {
            throw new Error("VRM renderer canvas does not have a parent element.");
        }
        resizeObserver.observe(parentElement);
    }

    private handleResize(): void {
        if (this.renderer.domElement.parentElement) {
            const width = positiveDimensionOrDefault(
                this.renderer.domElement.parentElement.clientWidth,
                window.innerWidth,
            );
            const height = positiveDimensionOrDefault(
                this.renderer.domElement.parentElement.clientHeight,
                window.innerHeight,
            );

            this.renderer.setSize(width, height);
            this.renderer.setPixelRatio(window.devicePixelRatio);
            this.vrmCamera.updateAspect(width / height);
        }
    }

    /* フレームごとのシーンの更新処理を記述する。派生クラスで環境差分のみ実装する。 */
    protected updateScene(): void {}

    // ページ固有の見え方補正（例: Looking Glass 実機の筐体角度）を camera 側へ委譲する。
    protected setCameraPitchCompensationDeg(deg: number): void {
        this.vrmCamera.setPitchCompensationDeg(deg);
    }

    protected setCameraViewPose(target: Vector3, cameraPosition: Vector3): void {
        this.vrmCamera.setViewPose(target, cameraPosition);
    }

    // LG 再開後などで OrbitControls の pointer 入力が不安定になる場合に再初期化する。
    protected refreshCameraInteractionBindings(): void {
        this.vrmCamera.refreshInteractionBindings();
    }

    // XR セッション終了後に canvas サイズ/投影が崩れるケース向けに、viewport 基準で再計算する。
    protected refreshRendererLayout(): void {
        this.handleResize();
    }

    // ページごとに座標グリッドの表示有無を切り替える。
    protected setGridHelperVisible(visible: boolean): void {
        this.gridHelper.visible = visible;
    }

    // 起動後の設定変更（Character ON/OFF）で VRM 本体の表示を切り替える。
    setCharacterVisible(visible: boolean): void {
        this.vrmCharacterManager.setVisible(visible);
        if (this.contactShadow) this.contactShadow.visible = visible;
    }

    /** 通常ページの定義を表示中の光源と床影へ反映する。人物の表示状態は別に保持する。 */
    setConversationScene(id: ConversationSceneId, environment?: WindowEnvironment): void {
        if (!this.contactShadow) return;
        const scene = resolveConversationScene(id);
        // 同じ部屋でも月・時刻・天候の変更時には照明を反映する。
        const key =
            environment && `${environment.month}/${environment.hour}/${environment.weather}`;
        if (scene === this.conversationScene && key === this.windowLightKey) return;
        this.windowLightKey = key;
        this.conversationScene = scene;
        this.vrmLight.applyLighting(environment?.lighting ?? scene.lighting, this.scene);
        this.contactShadow.material.visible = scene.contactShadow;
        this.upperBodyShadows?.setEnabled(scene.upperBodyShadows, scene.lighting.direction);
        this.faceShading?.setScale(scene.faceToonyScale);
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

    /* WebXR対応チェック */
    private async checkXRSupport(): Promise<void> {
        if ("xr" in navigator) {
            try {
                // 'immersive-vr'モードがサポートされているかチェック
                const isSupported = await navigator.xr?.isSessionSupported(this.xrSessionMode);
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
}

function positiveDimensionOrDefault(value: number, defaultValue: number): number {
    return value > 0 ? value : defaultValue;
}
