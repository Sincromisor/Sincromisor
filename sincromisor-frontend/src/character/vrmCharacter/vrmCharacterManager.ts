import { type VRM, VRMUtils } from "@pixiv/three-vrm";
import type { Object3D, Scene } from "three";
import { Timer, Vector3 } from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import type { MinimalAvatarMotionProfile } from "../avatarProfile/minimalAvatarMotionProfile";
import {
    type CharacterBehaviorSnapshot,
    CharacterBehaviorState,
} from "../behavior/characterBehaviorState";
import type { EyeBehaviorController } from "../behavior/eyeBehaviorController";
import type { FaceEmotionController } from "../behavior/faceEmotionController";
import type { FaceMorphController } from "../behavior/faceMorphController";
import type { HeadBoneController } from "../behavior/headBoneController";
import { SincroFaceRetargeter } from "../retargeting/sincroFaceRetargeter";
import {
    type SincroPoseRetargetConfig,
    SincroPoseRetargeter,
} from "../retargeting/sincroPoseRetargeter";
import type { LiveInputTiming } from "../runtime/sincroMotionClock";
import { SincroVrmPoseComposerService } from "../runtime/sincroVrmPoseComposer";
import type { VRMCamera } from "../scene/vrmCamera";
import type { ArmBoneController } from "./armBoneController";
import type { CharacterMotionTuning } from "./characterMotionConfig";
import type { CharacterRootStabilizer } from "./characterRootStabilizer";
import type { LegBoneController } from "./legBoneController";
import {
    isLoadedVrm,
    prepareCandidateVrmScene,
    prepareVrmPortraitSafely,
    type VRMCharacterManagerOptions,
} from "./vrmCandidatePreparation";
import { VrmCharacterFrameUpdater } from "./vrmCharacterFrameUpdater";
import type { VRMDiagnostics } from "./vrmDiagnostics";
import { loadVrmModel } from "./vrmModelLoader";
import { createVrmModelRuntime } from "./vrmModelRuntime";
import type { PrepareVrmPortrait } from "./vrmPortraitImage";

export type { VRMCharacterManagerOptions };

/**
 * VRM 1.0 の読込・安全なモデル交換・各制御処理の所有を担う。
 * 毎フレームの姿勢合成とボーン・モーフ適用は `VrmCharacterFrameUpdater` へ委譲する。
 */
export class VRMCharacterManager {
    public vrm?: VRM;
    public headBoneController?: HeadBoneController;
    public armBoneController?: ArmBoneController;
    public legBoneController?: LegBoneController;
    public rootStabilizer?: CharacterRootStabilizer;
    public mouthMorphController?: FaceMorphController;
    public emotionMorphController?: FaceEmotionController;
    public eyeBehaviorController?: EyeBehaviorController;
    public characterPosition: Vector3 = new Vector3(0, 0, 0);
    private readonly timer = new Timer();
    private readonly hipsBasePosition: Vector3 = new Vector3(0, 0, 0);
    private readonly scene: Scene;
    private readonly vrmCamera: VRMCamera;
    private defaultPosition: Vector3 = new Vector3(0, 0, 0);
    private rootBone?: Object3D;
    private readonly behaviorState: CharacterBehaviorState;
    private readonly sincroFaceRetargeter = new SincroFaceRetargeter();
    private sincroPoseRetargeter = new SincroPoseRetargeter();
    private poseComposer = new SincroVrmPoseComposerService();
    private frameUpdater?: VrmCharacterFrameUpdater;
    private cachedAvatarMotionProfile?: AvatarMotionProfile;
    private cachedMinimalAvatarMotionProfile?: MinimalAvatarMotionProfile;
    private poseConfig: Partial<SincroPoseRetargetConfig> = {};
    private motionTuning: Partial<CharacterMotionTuning> = {};
    /** 採用前に画像を準備し、モデル交換の成功後に表示へ反映する。 */
    private readonly preparePortrait?: PrepareVrmPortrait;
    private readonly diagnostics?: VRMDiagnostics;
    private readonly onModelBounds?: VRMCharacterManagerOptions["onModelBounds"];
    private readonly onModelAdopted?: VRMCharacterManagerOptions["onModelAdopted"];
    private readonly enableInitialUpperBodyFraming: boolean;
    private visible = true;
    private readonly retainVrmUrl?: (url: string) => () => void;
    private disposed = false;
    private loadGeneration = 0;
    private activeUrl?: string;
    /** 初回読込の結果。再試行と交換は replaceVrm へ渡す。 */
    readonly ready: Promise<void>;

    constructor(options: VRMCharacterManagerOptions) {
        this.diagnostics = options.diagnostics;
        this.scene = options.scene;
        this.vrmCamera = options.vrmCamera;
        this.preparePortrait = options.preparePortrait;
        this.retainVrmUrl = options.retainVrmUrl;
        this.enableInitialUpperBodyFraming = options.enableInitialUpperBodyFraming ?? false;
        this.onModelBounds = options.onModelBounds;
        this.onModelAdopted = options.onModelAdopted;
        this.behaviorState = CharacterBehaviorState.getManager();
        this.ready = this.replaceVrm(options.vrmUrl, options.loadSignal);
        // 初回失敗は replaceVrm で記録済み。ready を待たない診断ページでも未処理拒否にしない。
        void this.ready.catch(() => undefined);
    }

    private getFrameUpdater(): VrmCharacterFrameUpdater {
        if (!this.frameUpdater) {
            this.frameUpdater = new VrmCharacterFrameUpdater();
        }
        return this.frameUpdater;
    }

    /** 非表示による更新休止からの再開時に、姿勢・口形・顔リターゲット・視線・頭部・揺れ物が大きな経過時間差で跳ぶのを防ぐ。 */
    resetMotionTimer(): void {
        this.getFrameUpdater().resetMotionTimer(this.timer);
        this.sincroFaceRetargeter.resetClock?.();
        this.mouthMorphController?.resetClock();
        this.eyeBehaviorController?.resetClock();
        this.headBoneController?.resetClock();
    }

    /**
     * 同一モデルは再利用し、現在の開始世代で準備できた候補だけを既存シーンへ反映する。
     * 読込・準備失敗は reject し、旧モデルを保持する。旧世代や取消し済みの候補は解放する。
     */
    async replaceVrm(url: string, signal?: AbortSignal): Promise<void> {
        const generation = ++this.loadGeneration;
        const isCurrent = () =>
            !this.disposed && generation === this.loadGeneration && !signal?.aborted;
        if (!isCurrent()) throw new DOMException("Model loading cancelled", "AbortError");
        if (url === this.activeUrl) return;
        const releaseUrl = this.retainVrmUrl?.(url);
        let gltf: GLTF | undefined;
        let adopted = false;
        try {
            gltf = await loadVrmModel(url);
            if (!isCurrent()) throw new DOMException("Model loading cancelled", "AbortError");
            const candidate: unknown = gltf.userData.vrm;
            if (!isLoadedVrm(candidate))
                throw new Error("Loaded GLTF does not contain a VRM instance.");
            // 同じモデルで再開始しても、採用済み画像の保存は続けられる。
            const portraitIsCurrent = () => (adopted ? this.vrm === candidate : isCurrent());
            const showPortrait = await prepareVrmPortraitSafely(
                this.preparePortrait,
                candidate,
                portraitIsCurrent,
                url,
            );
            if (!isCurrent()) throw new DOMException("Model loading cancelled", "AbortError");
            this.attachLoadedVrm(gltf, candidate, isCurrent);
            this.activeUrl = url;
            adopted = true;
            try {
                showPortrait?.();
            } catch (error) {
                frontendLogger.warn("Failed to display VRM portrait.", { error });
            }
            frontendLogger.diagnostic("model", "ready");
        } catch (error) {
            if (gltf && !adopted) VRMUtils.deepDispose(gltf.scene);
            if (isCurrent()) frontendLogger.error("Failed to load VRM model.", { error });
            throw error;
        } finally {
            releaseUrl?.();
        }
    }

    private attachLoadedVrm(gltf: GLTF, candidate: VRM, isCurrent: () => boolean): void {
        // 候補側の変換器と合成器も新規に作り、準備失敗で旧モデルの内部状態を壊さない。
        const next = createVrmModelRuntime({
            vrm: candidate,
            camera: this.vrmCamera,
            config: this.poseConfig,
            tuning: this.motionTuning,
            elapsedSeconds: this.getFrameUpdater().motionElapsedSeconds,
            diagnostics: this.diagnostics,
        });
        const { profile, minimalProfile } = prepareCandidateVrmScene({
            gltf,
            candidate,
            runtime: next,
            visible: this.visible,
            vrmCamera: this.vrmCamera,
            enableInitialUpperBodyFraming: this.enableInitialUpperBodyFraming,
            onModelBounds: this.onModelBounds,
            diagnostics: this.diagnostics,
            isCurrent,
        });
        const previous = this.vrm;
        this.scene.add(candidate.scene);
        this.applyModelRuntime(next);
        // 旧モデル破棄前に材質可視状態を復元し、新モデルへ初回描画前の品質段階を適用する。
        this.onModelAdopted?.(candidate);
        // モデル固有のプロファイル変換結果はモデル交換まで不変のため、採用時に一度だけキャッシュする。
        this.cachedAvatarMotionProfile = profile;
        this.cachedMinimalAvatarMotionProfile = minimalProfile;
        this.sincroFaceRetargeter.reset();
        this.getFrameUpdater().resetForModelSwap();
        // 交換が成功するまで旧シーンと制御を保持し、その後だけ旧 GPU 資源を解放する。
        if (previous) {
            this.scene.remove(previous.scene);
            VRMUtils.deepDispose(previous.scene);
        }
    }

    private applyModelRuntime(next: ReturnType<typeof createVrmModelRuntime>): void {
        this.vrm = next.vrm;
        this.sincroPoseRetargeter = next.sincroPoseRetargeter;
        this.poseComposer = next.poseComposer;
        this.headBoneController = next.headBoneController;
        this.armBoneController = next.armBoneController;
        this.legBoneController = next.legBoneController;
        this.rootStabilizer = next.rootStabilizer;
        this.mouthMorphController = next.mouthMorphController;
        this.emotionMorphController = next.emotionMorphController;
        this.eyeBehaviorController = next.eyeBehaviorController;
        this.rootBone = next.rootBone;
        this.defaultPosition = next.defaultPosition;
    }

    /** 対話状態から姿勢を合成し、各制御器と VRM へ毎フレーム反映する。 */
    update(nowMs: number = performance.now()): void {
        this.getFrameUpdater().update(
            {
                vrm: this.vrm,
                timer: this.timer,
                behaviorState: this.behaviorState,
                sincroFaceRetargeter: this.sincroFaceRetargeter,
                sincroPoseRetargeter: this.sincroPoseRetargeter,
                poseComposer: this.poseComposer,
                headBoneController: this.headBoneController,
                eyeBehaviorController: this.eyeBehaviorController,
                mouthMorphController: this.mouthMorphController,
                emotionMorphController: this.emotionMorphController,
                legBoneController: this.legBoneController,
                rootStabilizer: this.rootStabilizer,
                rootBone: this.rootBone,
                defaultPosition: this.defaultPosition,
                characterPosition: this.characterPosition,
                hipsBasePosition: this.hipsBasePosition,
                motionTuning: this.motionTuning,
                avatarMotionProfile: this.cachedAvatarMotionProfile,
                minimalAvatarMotionProfile: this.cachedMinimalAvatarMotionProfile,
                diagnostics: this.diagnostics,
            },
            nowMs,
        );
    }

    /** 後続の motion controller / デバッグ UI が毎フレームの集約済み入力を読むための口。 */
    behaviorSnapshot(): CharacterBehaviorSnapshot {
        const updater = this.getFrameUpdater();
        if (!updater.latestBehaviorSnapshot) {
            updater.latestBehaviorSnapshot = this.behaviorState.update();
        }
        return updater.latestBehaviorSnapshot;
    }

    /** 起動後に Character トグルを変更した時の可視状態反映に使う。 */
    setVisible(visible: boolean): void {
        this.visible = visible;
        if (this.vrm) {
            this.vrm.scene.visible = visible;
        }
    }

    setMotionTuning(tuning: Partial<CharacterMotionTuning>): void {
        this.motionTuning = { ...this.motionTuning, ...tuning };
        this.eyeBehaviorController?.setTuning(tuning);
    }

    /** 診断操作などの姿勢調整を姿勢変換処理へ渡す。 */
    setSincroPoseRetargetConfig(config: Partial<SincroPoseRetargetConfig>): void {
        this.poseConfig = { ...this.poseConfig, ...config };
        this.sincroPoseRetargeter.setConfig(config);
    }

    getAvatarMotionProfile(): AvatarMotionProfile | undefined {
        return this.sincroPoseRetargeter.getAvatarMotionProfile();
    }

    /** 描画計測用に、現在反映対象となる最新ライブ入力の受領時刻を返す。 */
    getLatestLiveInputTiming(): LiveInputTiming | undefined {
        return this.behaviorState.latestLiveInputTiming();
    }

    /** シーン破棄時に進行中の読込世代を無効化し、採用済みの VRM 資源を解放する。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.loadGeneration += 1;
        this.activeUrl = undefined;
        const current = this.vrm;
        this.vrm = undefined;
        this.onModelAdopted?.(undefined);
        if (current) {
            this.scene.remove(current.scene);
            VRMUtils.deepDispose(current.scene);
        }
    }
}
