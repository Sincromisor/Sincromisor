import { subscribePackages } from "../../character/scene/packages/sceneRegistry";
import { readVrmRendererForceWebGlOverride } from "../../character/scene/vrmRendererBackend";
import {
    formatVrmRendererLossStatus,
    type VrmRendererLossState,
} from "../../character/scene/vrmRendererLossRecovery";
import { installVrmRenderMetricsWindowApi } from "../../character/scene/vrmRenderMetricsWindowApi";
import { VRMScene } from "../../character/scene/vrmScene";
import type { PrepareVrmPortrait } from "../../character/vrmCharacter/vrmPortraitImage";
import { UserMediaManager } from "../../features/media/userMedia/userMediaManager";
import { unavailableTalkModeReason } from "../../features/rtc/rtcBoundarySchema";
import { rtcConfigManager } from "../../features/rtc/sincroRtcConfigManager";
import { SincroAppController, type SincroAppSettingsSnapshot } from "../controller";
import { assertCustomVoiceAvailable } from "../controller/translateSession";
import type { SincroSettingsPage } from "../settings/sincroAppSettingsPersistence";
import { applySincroSceneRuntimeSettings } from "./sincroVrmSceneSettingsSync";
import { SincroVrmThumbnailController } from "./sincroVrmThumbnailController";

/** Reactが配置済みの描画領域と操作領域。初期化処理はDOM探索を行わない。 */
export type SincroVRMRoots = {
    canvasRoot: HTMLDivElement;
    characterControlLayer: HTMLDivElement;
};

/** VRMページの機器確認・設定復元・アプリ開始を組み立て、描画資源はシーンへ委ねる。 */
export class SincroVRMInitializer {
    protected readonly charCanvas: HTMLDivElement;
    protected readonly characterControlLayer: HTMLDivElement;
    protected readonly appController: SincroAppController;
    private readonly thumbnails: SincroVrmThumbnailController;
    private selectionWasPending = true;
    private displayedVrmUrl?: string;
    private initialized = false;
    private stopWindowClock?: () => void;
    protected activeScene?: VRMScene;
    protected readonly settingsPage: SincroSettingsPage = "simple-vrm";
    private stopPackages?: () => void;
    private uninstallRenderMetricsApi?: () => void;
    protected readonly initialSettings: Partial<SincroAppSettingsSnapshot> = {};

    /** 配置済みの領域とページ設定を受け取り、初期化成功時だけOBS自動開始へ進む。 */
    public static bootstrap<TInitializer extends SincroVRMInitializer>(
        this: new (
            roots: SincroVRMRoots,
        ) => TInitializer,
        roots: SincroVRMRoots,
        initialSettings: Partial<SincroAppSettingsSnapshot> = {},
    ): TInitializer {
        const initializer = new this(roots);
        initializer.initialize(initialSettings);
        initializer.startAutomatically();
        return initializer;
    }

    constructor(roots: SincroVRMRoots) {
        this.charCanvas = roots.canvasRoot;
        this.characterControlLayer = roots.characterControlLayer;
        this.appController = new SincroAppController();
        this.thumbnails = new SincroVrmThumbnailController(this.appController);
        // startup toggles のページごとの有効性を先に知らせ、React UI の「未対応項目表示」に反映する。
        // simple-vrm 現行実装では startup toggles の Talk/Inspector/VR は scene初期化へ未接続。
        this.appController.setStartupSettingsCapabilities({
            enableTalk: false,
            enableInspector: false,
            enableVR: false,
        });
        this.appController.setStartHooks({
            prepareStart: (signal) => this.prepareStart(signal),
            retryRender: () => this.retryActiveSceneRenderer(),
            onRelease: () => {
                this.stopPackages?.();
                this.stopWindowClock?.();
                this.uninstallRenderMetricsApi?.();
                this.uninstallRenderMetricsApi = undefined;
                this.activeScene?.dispose?.();
                this.activeScene = undefined;
                this.thumbnails.release();
            },
            beforeStart: () => {
                if (!this.initialized) throw new Error("VRM page is not initialized.");
            },
            afterStart: () => this.appController.dialog.close(),
        });
    }

    /** 機器状態・アイコン復元・シーン設定購読を開始する。同期失敗時は登録済み購読を解除する。 */
    initialize(initialSettings: Partial<SincroAppSettingsSnapshot> = {}): void {
        if (this.initialized) return;
        try {
            // 操作可能状態を確定してから、ページ既定値・保存値・許可済みURL設定を一括適用する。
            this.getUserMediaAvailabilityCheck();
            this.appController.dialog.updateCharacterAvailabilityStatus(true);
            this.appController.restoreSettings(
                this.settingsPage,
                this.initialSettings,
                initialSettings,
            );
            this.initializePageBindings();
            if (this.settingsPage === "simple-vrm")
                this.stopPackages = subscribePackages(() =>
                    this.syncSceneRuntimeSettings(this.appController.state.getSettingsSnapshot()),
                );
            this.initialized = true;
        } catch (error) {
            this.appController.releaseEventSubscriptions();
            throw error;
        }
    }

    private initializePageBindings(): void {
        // VRMロード完了前でも、前回キャッシュ済みのアイコンを即座に表示する。
        this.thumbnails.restoreCached();
        this.appController.debug.setRTCStopButtonEventListener(() => {
            this.appController.rtc.stop();
        });
        this.appController.connectPoseSettings((config) => {
            this.activeScene?.setSincroPoseRetargetConfig(config);
        });
        this.bindRuntimeSettingsSync();
    }

    /** ページ設定と初期化が確定した後に呼ぶ。手動開始との重複はアプリが抑止する。 */
    startAutomatically(): void {
        if (!this.initialized) throw new Error("VRM page is not initialized.");
        if ("obsstudio" in window) this.appController.start();
    }

    private getUserMediaAvailabilityCheck(): void {
        // ブラウザ API 自体が無い環境では、非 Secure Context か非対応かを区別して開始ボタン状態へ反映する。
        if (!UserMediaManager.hasGetUserMedia()) {
            const reason =
                typeof window !== "undefined" && window.isSecureContext === false
                    ? "insecure_context"
                    : "unsupported";
            this.appController.dialog.updateUserMediaAvailabilityStatus(false, reason);
        }
    }

    /** 保存確定とモデル反映を待ち、取消し・失敗後はダイアログと機器を開始しない。 */
    private async prepareStart(signal: AbortSignal): Promise<void> {
        // 設定画面を開いたまま配置が変わっても、未提供の体験ではダイアログを閉じず、選び直せるようにする。
        // RTCが到達不能な環境では従来どおりシーンの起動を許し、実際の接続は設定取得に成功したときだけ行う。
        const [, config] = await Promise.all([
            this.appController.dialog.waitForVrmSelection(),
            rtcConfigManager.getConfig().catch(() => undefined),
        ]);
        if (signal.aborted) return;
        if (!this.initialized) throw new Error("VRM page is not initialized.");
        if (config) {
            const reason = unavailableTalkModeReason(
                config.conversationModes,
                this.appController.getSettingsSnapshot().talkMode,
            );
            if (reason) throw new Error(reason);
        }
        await assertCustomVoiceAvailable(this.appController.getSettingsSnapshot());
        if (signal.aborted || !this.appController.dialog.isCharacterEnabled()) return;
        const url = this.appController.dialog.getSelectedVrmUrl();
        this.appController.dialog.setVrmModelStatus("選択したモデルを読み込んでいます");
        if (signal.aborted) return;
        let candidateScene: VRMScene | undefined;
        const disposeCandidateOnAbort = () => {
            candidateScene?.dispose?.();
        };
        signal.addEventListener("abort", disposeCandidateOnAbort, { once: true });
        try {
            if (!this.activeScene) {
                candidateScene = this.prepareCandidateScene(signal);
                await candidateScene.ready;
                if (signal.aborted) {
                    candidateScene.dispose?.();
                    return;
                }
                this.adoptActiveScene(candidateScene);
                candidateScene = undefined;
            } else {
                await this.activeScene.replaceVrm(url, signal);
            }
            if (signal.aborted) return;
            this.displayedVrmUrl = url;
            this.appController.dialog.setVrmModelStatus("選択したモデルを表示中");
        } catch (error) {
            candidateScene?.dispose?.();
            if (!signal.aborted) {
                this.appController.dialog.setVrmModelStatus(
                    this.displayedVrmUrl
                        ? "選択したモデルを反映できませんでした。前のモデルを表示しています。「開始」で再試行できます"
                        : "キャラクターを表示できませんでした。別のVRMを選ぶか「開始」で再試行できます",
                );
            }
            throw error;
        } finally {
            signal.removeEventListener("abort", disposeCandidateOnAbort);
        }
    }

    /** 初回候補シーンを生成・設定して開始要求だけを行い、成功するまで activeScene へ採用しない。 */
    protected prepareCandidateScene(signal?: AbortSignal): VRMScene {
        const vrmScene = this.createScene(signal);
        try {
            vrmScene.setSincroPoseRetargetConfig(this.appController.pose.getConfig());
            this.applySceneRuntimeSettings(
                vrmScene,
                this.appController.state.getSettingsSnapshot(),
            );
            vrmScene.start();
            return vrmScene;
        } catch (error) {
            vrmScene.dispose?.();
            throw error;
        }
    }

    private adoptActiveScene(vrmScene: VRMScene): void {
        this.activeScene = vrmScene;
        this.uninstallRenderMetricsApi?.();
        const metrics = vrmScene.renderMetricsController;
        if (metrics) {
            this.uninstallRenderMetricsApi = installVrmRenderMetricsWindowApi(metrics);
        }
    }

    /** 通常ページはXRを無効にし、WebGPURenderer と MToonNodeMaterial で上半身構図を構成する。 */
    protected createScene(signal?: AbortSignal): VRMScene {
        // scene 初期値（VRM URL）は dialog bridge 経由で取得し、DialogManager 実装に直接依存しない。
        const vrmScene: VRMScene = new VRMScene({
            diagnostics: this.appController.debug.vrmDiagnostics,
            canvasRoot: this.charCanvas,
            characterControlLayer: this.characterControlLayer,
            vrmUrl: this.appController.dialog.getSelectedVrmUrl(),
            loadSignal: signal,
            retainVrmUrl: (url) => this.appController.dialog.retainVrmUrl(url),
            xrMode: false,
            preparePortrait: this.preparePortrait,
            indoorScene: true,
            enableInitialUpperBodyFraming: true,
            rendererPage: "simple-vrm",
            forceWebGL: readVrmRendererForceWebGlOverride(),
            onRendererLossStateChange: this.handleRendererLossStateChange,
        });
        return vrmScene;
    }

    /** 稼働中の体験や機器を維持したまま、喪失した描画器だけの復旧を再試行する。 */
    private retryActiveSceneRenderer(): boolean {
        if (this.activeScene?.isRendererRecovering?.()) return true;
        if (!this.activeScene?.needsRendererRecovery?.()) return false;
        this.appController.dialog.setVrmModelStatus("キャラクター描画を再準備しています");
        void this.activeScene.retryRendererRecovery();
        return true;
    }

    /** 描画デバイス喪失・復旧の状態を画面へ示し、失敗時は稼働中のまま再試行導線を案内する。 */
    protected readonly handleRendererLossStateChange = (state: VrmRendererLossState): void => {
        this.appController.dialog.setVrmModelStatus(formatVrmRendererLossStatus(state));
    };

    /** 描画側の候補と画面の選択が一致する間だけ、アイコンを準備・反映する。 */
    protected readonly preparePortrait: PrepareVrmPortrait = (readPortrait, isCurrent, modelUrl) =>
        this.thumbnails.prepare(
            readPortrait,
            () => isCurrent() && modelUrl === this.appController.dialog.getSelectedVrmUrl(),
        );

    /** 起動後の通常設定を生成済みシーンへ通知する。生成前の通知は初回接続時に補う。 */
    protected bindRuntimeSettingsSync(): void {
        this.appController.subscribe((event) => {
            if (event.type === "dialog_vrm_ui_state") {
                const pending = event.uiState.isSelectionPending;
                if (pending && !this.selectionWasPending) this.thumbnails.invalidate();
                this.selectionWasPending = pending;
            }
            if (event.type !== "settings_snapshot") {
                return;
            }
            this.syncSceneRuntimeSettings(event.settings);
        });
    }

    /** シーン生成後の可視性・動作強度を同期する。姿勢調整は専用購読で反映する。 */
    protected syncSceneRuntimeSettings(settings: SincroAppSettingsSnapshot): void {
        if (!this.activeScene) {
            return;
        }
        this.applySceneRuntimeSettings(this.activeScene, settings);
    }

    private applySceneRuntimeSettings(scene: VRMScene, settings: SincroAppSettingsSnapshot): void {
        this.stopWindowClock = applySincroSceneRuntimeSettings({
            scene,
            settings,
            settingsPage: this.settingsPage,
            stopWindowClock: this.stopWindowClock,
            onWindowClockTick: () =>
                this.syncSceneRuntimeSettings(this.appController.state.getSettingsSnapshot()),
        });
    }
}
