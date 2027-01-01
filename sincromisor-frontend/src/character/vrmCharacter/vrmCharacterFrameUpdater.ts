/**
 * VRM キャラクターの毎フレーム更新（時刻進行・顔/姿勢リターゲット・姿勢合成・ボーン適用・診断通知）を担う。
 * モデル読込とライフサイクル管理を担う `VRMCharacterManager` から毎フレーム処理を切り離す。
 */
import type { VRM } from "@pixiv/three-vrm";
import { type Object3D, type Timer, Vector3 } from "three";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import type { MinimalAvatarMotionProfile } from "../avatarProfile/minimalAvatarMotionProfile";
import type {
    CharacterBehaviorSnapshot,
    CharacterBehaviorState,
} from "../behavior/characterBehaviorState";
import type { EyeBehaviorController } from "../behavior/eyeBehaviorController";
import type { FaceEmotionController } from "../behavior/faceEmotionController";
import type { FaceMorphController } from "../behavior/faceMorphController";
import type { HeadBoneController } from "../behavior/headBoneController";
import type { SincroFaceRetargeter } from "../retargeting/sincroFaceRetargeter";
import type { SincroPoseRetargeter } from "../retargeting/sincroPoseRetargeter";
import { summarizeComposerDryRun } from "../runtime/sincroMotionObserveOnlyPipelineTypes";
import type {
    SincroVrmPoseComposerResult,
    SincroVrmPoseComposerService,
} from "../runtime/sincroVrmPoseComposer";
import {
    type CharacterMotionTuning,
    DEFAULT_CHARACTER_MOTION_TUNING,
} from "./characterMotionConfig";
import type { CharacterRootStabilizer } from "./characterRootStabilizer";
import { computeChatHipsBounceY } from "./chatTorsoIdleMotion";
import type { LegBoneController } from "./legBoneController";
import {
    applyFullNormalizedPoseApplication,
    type FullNormalizedPoseApplicationResult,
} from "./normalizedPoseWriter";
import type { VRMDiagnostics } from "./vrmDiagnostics";

/** 毎フレーム更新に必要なモデル・各制御器・キャッシュ済みプロファイルの読み取り境界。 */
export type VrmCharacterFrameContext = {
    vrm?: VRM;
    timer: Timer;
    behaviorState: CharacterBehaviorState;
    sincroFaceRetargeter: SincroFaceRetargeter;
    sincroPoseRetargeter: SincroPoseRetargeter;
    poseComposer: SincroVrmPoseComposerService;
    headBoneController?: HeadBoneController;
    eyeBehaviorController?: EyeBehaviorController;
    mouthMorphController?: FaceMorphController;
    emotionMorphController?: FaceEmotionController;
    legBoneController?: LegBoneController;
    rootStabilizer?: CharacterRootStabilizer;
    rootBone?: Object3D;
    defaultPosition: Vector3;
    characterPosition: Vector3;
    hipsBasePosition?: Vector3;
    motionTuning: Partial<CharacterMotionTuning>;
    avatarMotionProfile?: AvatarMotionProfile;
    minimalAvatarMotionProfile?: MinimalAvatarMotionProfile;
    diagnostics?: VRMDiagnostics;
};

type FrameTiming = {
    deltaSeconds: number;
    elapsedSeconds: number;
    motionTimeMs: number;
    motionDeltaSeconds: number;
    poseTimeMs?: number;
    handTimeMs?: number;
};

/** 毎フレームの時刻差分・フォールバックキャッシュ・最新行動スナップショットを保持して適用する。 */
export class VrmCharacterFrameUpdater {
    private motionSeries?: number;
    private lastMotionTimeMs?: number;
    private resetTimerOnNextUpdate = false;
    private readonly fallbackHipsBasePosition = new Vector3(0, 0, 0);
    private lastDisabledPoseKey?: string;
    private lastDisabledPoseFallback?: CharacterBehaviorSnapshot["poseMotion"];
    public motionElapsedSeconds = 0;
    public latestBehaviorSnapshot?: CharacterBehaviorSnapshot;

    /** 非表示休止からの再開時に経過時間差が跳ばないようタイマー状態を初期化する。 */
    resetMotionTimer(timer?: Timer): void {
        timer?.reset();
        this.lastMotionTimeMs = undefined;
        this.resetTimerOnNextUpdate = true;
    }

    /** VRM モデル交換時に、旧モデル由来のフレーム差分・無効姿勢キャッシュを破棄する。 */
    resetForModelSwap(): void {
        this.lastDisabledPoseKey = undefined;
        this.lastDisabledPoseFallback = undefined;
        this.motionSeries = undefined;
        this.lastMotionTimeMs = undefined;
    }

    /** 対話状態から姿勢を合成し、頭部・表情、最終姿勢、脚、VRM内部更新、腰の復元の順に反映する。 */
    update(ctx: VrmCharacterFrameContext, nowMs: number): void {
        const timing = this.advanceTiming(ctx, nowMs);
        const snapshot = ctx.behaviorState.update(nowMs);
        this.latestBehaviorSnapshot = snapshot;

        const sincroFace = ctx.sincroFaceRetargeter.retarget(snapshot.faceMotion, snapshot.nowMs);
        const poseMotion = this.resolvePoseMotionForRetarget(snapshot);
        const sincroPose = ctx.sincroPoseRetargeter.retarget(poseMotion, timing.motionTimeMs, {
            mediaTimeMs: timing.poseTimeMs,
            temporal:
                timing.poseTimeMs === undefined
                    ? undefined
                    : snapshot.sincroMotionPipeline?.temporal,
            profile: ctx.minimalAvatarMotionProfile,
        });
        ctx.diagnostics?.onPoseRetargetFrame?.(sincroPose);

        const composerResult = composePoseForFrame(ctx, snapshot, sincroPose, timing, nowMs);
        applyControllersAndPose(ctx, snapshot, sincroFace, composerResult);
        ctx.legBoneController?.update(this.motionElapsedSeconds);
        ctx.vrm?.update(timing.deltaSeconds);
        this.applyRootPosition(ctx, snapshot);
    }

    private advanceTiming(ctx: VrmCharacterFrameContext, nowMs: number): FrameTiming {
        const clock = ctx.behaviorState.motionClock.evaluate(nowMs);
        if (clock.series !== this.motionSeries) {
            ctx.sincroPoseRetargeter.reset();
            ctx.poseComposer.reset();
            this.lastMotionTimeMs = undefined;
            this.motionSeries = clock.series;
        }
        const motionTimeMs = clock.poseTimeMs ?? nowMs;
        const motionDeltaSeconds =
            this.lastMotionTimeMs === undefined
                ? 1 / 60
                : Math.max(0, motionTimeMs - this.lastMotionTimeMs) / 1000;
        this.lastMotionTimeMs = motionTimeMs;
        // Timer は読取りでは進まないため、同じフレーム時刻で一度更新して秒単位の差分を共有する。
        ctx.timer.update(nowMs);
        const deltaSeconds = this.resetTimerOnNextUpdate ? 0 : ctx.timer.getDelta();
        this.resetTimerOnNextUpdate = false;
        this.motionElapsedSeconds += deltaSeconds;
        return {
            deltaSeconds,
            elapsedSeconds: this.motionElapsedSeconds,
            motionTimeMs,
            motionDeltaSeconds,
            poseTimeMs: clock.poseTimeMs,
            handTimeMs: clock.handTimeMs,
        };
    }

    /** 姿勢同期が無効な間、同一観測に対するフォールバック生成を繰り返さない。 */
    private resolvePoseMotionForRetarget(
        snapshot: CharacterBehaviorSnapshot,
    ): CharacterBehaviorSnapshot["poseMotion"] {
        if (snapshot.motionPolicy.allowPoseRetarget) {
            return snapshot.poseMotion;
        }
        // CharacterBehaviorSnapshot は毎フレーム複製されるため、参照ではなく観測メタ情報で同一性を判定する。
        const pose = snapshot.poseMotion;
        const key = `${pose.trackingEnabled}:${pose.lastUpdatedAtMs ?? ""}`;
        if (this.lastDisabledPoseKey !== key || !this.lastDisabledPoseFallback) {
            this.lastDisabledPoseKey = key;
            this.lastDisabledPoseFallback = {
                ...pose,
                detected: false,
                confidence: 0,
                degradedToFaceOnly: true,
                fallbackReason: "pose_retarget_disabled",
            };
        }
        return this.lastDisabledPoseFallback;
    }

    private applyRootPosition(
        ctx: VrmCharacterFrameContext,
        snapshot: CharacterBehaviorSnapshot,
    ): void {
        if (!ctx.rootBone) return;
        const hipsBase = ctx.hipsBasePosition ?? this.fallbackHipsBasePosition;
        hipsBase.copy(ctx.defaultPosition).add(ctx.characterPosition);
        ctx.rootBone.position.copy(hipsBase);
        const offsetY =
            snapshot.talkMode === "chat"
                ? computeChatHipsBounceY(
                      this.motionElapsedSeconds,
                      resolveChatMotionScale(ctx, snapshot),
                      ctx.poseComposer.getChatPosture()?.nod ?? 0,
                  )
                : 0;
        ctx.rootStabilizer?.update(hipsBase, offsetY);
    }
}

function resolveChatMotionScale(
    ctx: VrmCharacterFrameContext,
    snapshot: CharacterBehaviorSnapshot,
): number {
    return (
        (ctx.motionTuning?.motionScale ?? DEFAULT_CHARACTER_MOTION_TUNING.motionScale) *
        snapshot.motionPolicy.idleMotionScale
    );
}

function composePoseForFrame(
    ctx: VrmCharacterFrameContext,
    snapshot: CharacterBehaviorSnapshot,
    sincroPose: ReturnType<SincroPoseRetargeter["retarget"]>,
    timing: FrameTiming,
    nowMs: number,
): SincroVrmPoseComposerResult {
    const isChat = snapshot.talkMode === "chat";
    return ctx.poseComposer.compose({
        frame: sincroPose,
        chatTorso: isChat
            ? {
                  elapsedSeconds: timing.elapsedSeconds,
                  behavior: { vad: snapshot.vad, gaze: snapshot.gaze, state: snapshot.state },
                  motionScale: resolveChatMotionScale(ctx, snapshot),
                  aiSpeech: snapshot.aiSpeech
                      ? {
                            isSpeaking: snapshot.aiSpeech.isSpeaking,
                            expressionCode: snapshot.aiSpeech.expressionCode,
                            beatId: snapshot.aiSpeech.beatId,
                            beatKind: snapshot.aiSpeech.beatKind,
                            beatIntensity: snapshot.aiSpeech.beatIntensity,
                            allowAiSpeechGesture: snapshot.motionPolicy.allowAiSpeechGesture,
                        }
                      : undefined,
              }
            : undefined,
        profile: ctx.avatarMotionProfile,
        semanticFinger: {
            intent: snapshot.sincroMotionPipeline?.intent,
            hand: snapshot.sincroMotionPipeline?.hand,
            mediaTimeMs: timing.handTimeMs,
            poseMediaTimeMs: timing.poseTimeMs,
            temporal: snapshot.sincroMotionPipeline?.temporal,
            trackingEnabled: snapshot.motionPolicy.allowPoseRetarget,
            observedAtMs: snapshot.sincroMotionPipeline?.hand?.lastUpdatedAtMs,
        },
        deltaSeconds: isChat ? timing.deltaSeconds : timing.motionDeltaSeconds,
        mediaTimeMs: isChat ? nowMs : timing.motionTimeMs,
    });
}

function applyControllersAndPose(
    ctx: VrmCharacterFrameContext,
    snapshot: CharacterBehaviorSnapshot,
    sincroFace: ReturnType<SincroFaceRetargeter["retarget"]>,
    composerResult: SincroVrmPoseComposerResult,
): void {
    ctx.headBoneController?.update(snapshot, sincroFace);
    ctx.eyeBehaviorController?.update(snapshot, sincroFace);
    ctx.mouthMorphController?.update(snapshot, sincroFace);
    ctx.emotionMorphController?.update(snapshot, sincroFace);
    const fullApplication = applyFullNormalizedPoseApplication(ctx.vrm, composerResult);
    // 診断購読が無い通常運転では、注釈付きコピーや要約の生成を省く。
    if (ctx.diagnostics?.onComposerSummary || ctx.diagnostics?.onComposerResult) {
        const observed = annotateFullNormalizedPoseApplication(
            appendComposerApplicationWarnings(composerResult, fullApplication.warnings),
            fullApplication,
        );
        ctx.diagnostics.onComposerSummary?.(summarizeComposerDryRun(observed));
        ctx.diagnostics.onComposerResult?.(observed);
    }
}

// 合成処理自体は VRM を書き込まないため、受け取った適用結果を管理側で診断用に付与する。
function annotateFullNormalizedPoseApplication(
    composerResult: SincroVrmPoseComposerResult,
    application: FullNormalizedPoseApplicationResult,
): SincroVrmPoseComposerResult {
    return {
        ...composerResult,
        fullNormalizedPoseApplication: {
            applied: application.applied,
            unavailableReason: application.unavailableReason,
        },
    };
}

function appendComposerApplicationWarnings(
    composerResult: SincroVrmPoseComposerResult,
    warnings: string[],
): SincroVrmPoseComposerResult {
    // 適用不可理由も合成結果の診断へまとめる。警告が無い場合は元のオブジェクトを保つ。
    if (warnings.length === 0) {
        return composerResult;
    }
    return {
        ...composerResult,
        warnings: [...composerResult.warnings, ...warnings],
    };
}
