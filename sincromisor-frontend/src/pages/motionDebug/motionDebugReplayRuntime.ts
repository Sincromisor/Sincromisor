/**
 * MotionReplayPlayer と tracker / scene / viewer state を接続する replay lifecycle owner。
 *
 * raw MediaPipe 正規化は `motionDebugReplayRawNormalizer`、派生レイヤー状態の保持と再計算は
 * `MotionDebugDerivedLayerStore`、タイマーと VRM 準備待ちは `MotionDebugReplayTimer` へ分離し、
 * 本クラスはリプレイ読込・開始/ステップ調停・フレーム適用に専念する。
 */
import type { CharacterBehaviorState } from "../../character/behavior/characterBehaviorState";
import type { CanonicalUpperBodyState } from "../../character/canonical/canonicalUpperBodyState";
import type {
    SincroMotionDebugFrame,
    SincroMotionDebugLogManifest,
} from "../../character/motionEvaluation/motionDebugLogSchema";
import type { MotionReplayApplyContext } from "../../character/motionEvaluation/motionReplayPlayer";
import { MotionReplayPlayer } from "../../character/motionEvaluation/motionReplayPlayer";
import type { SincroMotionReplayRawResultFrame } from "../../character/motionEvaluation/motionReplayRawResultSchema";
import type { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import type { SincroGestureMotionSnapshot } from "../../features/gaze/gestureTracking/sincroGestureMotionSnapshot";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import {
    type MotionDebugDerivedLayerSnapshot,
    MotionDebugDerivedLayerStore,
} from "./motionDebugDerivedLayerStore";
import { readMotionDebugReplayText } from "./motionDebugReplayInput";
import {
    formatMotionDebugReplayLogText,
    normalizeReplayRawFrame,
} from "./motionDebugReplayRawNormalizer";
import { MotionDebugReplayTimer } from "./motionDebugReplayTimer";
import type { MotionDebugSceneRuntime } from "./motionDebugSceneRuntime";
import type { MotionDebugTrackerBridge } from "./motionDebugTrackerBridge";
import type {
    MotionDebugReplayFrameResult,
    MotionDebugReplayLoadResult,
    MotionDebugReplayState,
    MotionDebugSnapshot,
    MotionDebugStatus,
} from "./types";

type MotionDebugReplayRuntimeParams = {
    tracker: MotionDebugTrackerBridge;
    behaviorState: CharacterBehaviorState;
    debugConsole: DebugConsoleManager;
    scene: MotionDebugSceneRuntime;
    derivedLayers?: MotionDebugDerivedLayerStore;
    getSnapshot: () => MotionDebugSnapshot;
    setStatus: (status: MotionDebugStatus, message: string) => void;
    stopActiveRuntime: (reason: string) => void;
    setAutoViewerMode: (mode: "replay") => void;
    renderSnapshot: () => void;
};

/** motion-debug page のリプレイ読込・開始/ステップ調停・フレーム適用を所有する。 */
export class MotionDebugReplayRuntime {
    private recompute = false;
    readonly player: MotionReplayPlayer<MotionDebugSnapshot>;
    private readonly derivedLayers: MotionDebugDerivedLayerStore;
    private readonly timer: MotionDebugReplayTimer;

    constructor(private readonly params: MotionDebugReplayRuntimeParams) {
        this.derivedLayers = params.derivedLayers ?? new MotionDebugDerivedLayerStore();
        this.player = new MotionReplayPlayer<MotionDebugSnapshot>({
            applyPoseSnapshot: (snapshot, context) =>
                this.applyReplayPoseSnapshot(snapshot, context),
            applyRawResult: (raw, context) => this.applyReplayRawResult(raw, context),
            readSnapshot: () => this.params.getSnapshot(),
        });
        this.timer = new MotionDebugReplayTimer({
            frameCount: () => this.player.frameCount(),
            frameMediaTimeMs: (frameIndex) => this.player.frameMediaTimeMs(frameIndex),
            stepReplay: (frameIndex) => this.player.stepReplay(frameIndex, { autoplay: true }),
            stopReplay: () => this.stopReplay(),
            setStatus: (status, message) => this.params.setStatus(status, message),
            renderSnapshot: () => this.params.renderSnapshot(),
        });
    }

    /** File または plain text の recording を読み込み、replay player と derived state を reset する。 */
    async loadRecording(
        fileOrText: unknown,
        signal?: AbortSignal,
    ): Promise<MotionDebugReplayLoadResult> {
        this.clearTimer();
        const textInput = await readMotionDebugReplayText(fileOrText);
        signal?.throwIfAborted();
        if (!textInput.ok) {
            this.params.setStatus("error", textInput.message);
            return textInput;
        }
        const result = this.player.loadRecordingText(textInput.text);
        this.resetCanonicalState();
        this.params.tracker.resetReliabilityState();
        this.resetTemporalState();
        if (result.ok) {
            this.params.stopActiveRuntime("motion_debug_replay_loaded");
            this.params.setStatus("stopped", "replay 読み込み済み");
        } else {
            this.params.setStatus("error", result.message);
        }
        this.params.renderSnapshot();
        return result;
    }

    /** 読み込み済み recording を指定 mode で開始する。描画器未準備時は完了後に自動実行する。 */
    startReplay(options: {
        mode: NonNullable<MotionDebugReplayState["mode"]>;
        autoplay?: boolean;
        /** 保存済み下流値を使わず、選択した入力段階から本番処理を再計算する。 */
        recompute?: boolean;
    }): MotionDebugReplayFrameResult {
        this.clearTimer();
        if (this.player.frameCount?.() === 0) {
            return this.executeStartReplay(options, true);
        }
        const pendingResult = this.timer.deferUntilSceneReady?.({
            scene: this.params.scene,
            mode: options.mode,
            frameIndex: undefined,
            stopActiveRuntime: this.params.stopActiveRuntime,
            onReady: () => this.executeStartReplay(options, false),
        });
        return pendingResult ?? this.executeStartReplay(options, true);
    }

    /** 指定 frame を適用し、隣接 forward step だけ temporal / intent hysteresis を継続する。 */
    stepReplay(frameIndex: number): MotionDebugReplayFrameResult {
        this.clearTimer();
        if (this.player.frameCount?.() === 0) {
            return this.executeStepReplay(frameIndex);
        }
        const mode = this.player.getReplayState().mode ?? "pose-snapshot";
        const pendingResult = this.timer.deferUntilSceneReady?.({
            scene: this.params.scene,
            mode,
            frameIndex,
            stopActiveRuntime: this.params.stopActiveRuntime,
            onReady: () => this.executeStepReplay(frameIndex),
        });
        return pendingResult ?? this.executeStepReplay(frameIndex);
    }

    /** replay timer と replay-derived temporal / intent state を停止時に破棄する。 */
    stopReplay(): MotionDebugReplayState {
        this.clearTimer();
        const state = this.player.stopReplay();
        this.resetTemporalState();
        this.params.setStatus("stopped", "replay 停止中");
        this.params.renderSnapshot();
        return state;
    }

    getReplayState(): MotionDebugReplayState {
        return this.player.getReplayState();
    }

    resetCanonicalState(): void {
        this.derivedLayers?.resetCanonical();
    }

    resetTemporalState(): void {
        this.derivedLayers?.resetTemporal();
    }

    snapshotState(): MotionDebugDerivedLayerSnapshot {
        return this.derivedLayers.snapshotState();
    }

    latestValidCanonical(): CanonicalUpperBodyState | undefined {
        return this.derivedLayers.latestValidCanonical();
    }

    replayFrames(): readonly SincroMotionDebugFrame[] {
        return this.player.replayFrames();
    }

    replayManifest(): SincroMotionDebugLogManifest | undefined {
        return this.player.replayManifest();
    }

    createReplayLogText(replayManifest: SincroMotionDebugLogManifest): string {
        return formatMotionDebugReplayLogText(replayManifest, this.player.replayFrames());
    }

    clearTimer(): void {
        this.timer.clear();
    }

    private executeStartReplay(
        options: {
            mode: NonNullable<MotionDebugReplayState["mode"]>;
            autoplay?: boolean;
            recompute?: boolean;
        },
        stopActive: boolean,
    ): MotionDebugReplayFrameResult {
        this.recompute = options.recompute === true;
        this.resetReplayHistory();
        if (this.player.getReplayState().currentFrameIndex !== undefined) {
            this.resetTemporalState();
        }
        if (stopActive) {
            this.params.stopActiveRuntime("motion_debug_replay_started");
        }
        this.params.behaviorState.setTalkMode("sincro");
        const result = this.player.startReplay({
            mode: options.mode,
            autoplay: options.autoplay,
        });
        if (result.ok) {
            // replay mode は実カメラを止め、保存済み frame を表示へ適用する開発者境界。
            this.params.setAutoViewerMode("replay");
        }
        this.timer.updateReplayStatus(result, options.autoplay === true);
        if (result.ok && options.autoplay === true) {
            this.timer.scheduleNextFrame(result.frameIndex);
        }
        this.params.renderSnapshot();
        return result;
    }

    private executeStepReplay(frameIndex: number): MotionDebugReplayFrameResult {
        const currentFrameIndex = this.player.getReplayState().currentFrameIndex;
        if (currentFrameIndex !== undefined && frameIndex !== currentFrameIndex + 1) {
            this.resetReplayHistory();
        }
        const result = this.player.stepReplay(frameIndex);
        this.timer.updateReplayStatus(result, false);
        this.params.renderSnapshot();
        return result;
    }

    /** 条件先頭と非連続移動では、推定・観測・表示の履歴をまとめて捨てる。 */
    private resetReplayHistory(): void {
        this.resetCanonicalState();
        this.resetTemporalState();
        this.params.tracker.resetReliabilityState();
        this.params.tracker.setHandSnapshot(undefined);
        this.params.behaviorState.motionClock.reset();
    }

    private applyReplayPoseSnapshot(
        snapshot: SincroPoseMotionSnapshot,
        context: MotionReplayApplyContext,
        gesture?: SincroGestureMotionSnapshot,
    ): MotionDebugSnapshot {
        const previousPose = this.params.tracker.setPoseSnapshot(snapshot);
        this.params.tracker.updateReplayReliability(
            snapshot,
            previousPose,
            this.recompute ? undefined : context.frame.reliability,
            context.mediaTimeMs,
            context.frame.video,
        );
        this.derivedLayers.updateFromReplayFrame({
            snapshot,
            context,
            gesture,
            recompute: this.recompute,
            tracker: this.params.tracker,
        });
        const observations = this.params.tracker.snapshotState();
        // 閲覧・比較とも現在選ばれた状態を本番リターゲットへ渡す。保存 finalPose は再利用しない。
        this.params.behaviorState.applySincroMotionPipelineState({
            pose: snapshot,
            face: observations.face,
            hand: observations.hand,
            canonical: this.derivedLayers.latestValidCanonical(),
            temporal: this.derivedLayers.latestValidTemporal(),
            reliability: this.params.tracker.latestValidReliability(),
            intent: this.derivedLayers.latestIntentState(),
            updatedAtMs: context.mediaTimeMs,
        });
        this.params.behaviorState.applyFaceMotion(observations.face, context.mediaTimeMs);
        this.params.tracker.applyReplayPoseSnapshot(snapshot, context.mediaTimeMs, () => {
            this.params.scene.renderOnce(context.mediaTimeMs);
        });
        return this.params.getSnapshot();
    }

    private applyReplayRawResult(
        raw: SincroMotionReplayRawResultFrame,
        context: MotionReplayApplyContext,
    ): MotionDebugSnapshot {
        this.params.tracker.setHandSnapshot(undefined);
        const { face, pose, hand, gesture } = normalizeReplayRawFrame(
            raw,
            context.mediaTimeMs,
            this.params.tracker.snapshotState().hand,
        );
        if (face !== undefined) this.params.tracker.setFaceSnapshot(face);
        if (hand !== undefined) this.params.tracker.setHandSnapshot(hand);
        if (pose === undefined) return this.params.getSnapshot();
        return this.applyReplayPoseSnapshot(pose, context, gesture);
    }
}
