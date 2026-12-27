// reason: structure-threshold-exception 行動モードと追跡状態を所有する既存クラスで、モード切替と時計の破棄を原子的に行う。
import type { Detection } from "@mediapipe/tasks-vision";
import type { AudioLipSyncFrame } from "../../features/audio/audioLipSync/audioLipSyncFrame";
import { TalkManager, type TalkManagerEvent } from "../../features/conversation/talk/talkManager";
import type { CharacterGaze } from "../../features/gaze/characterGaze/characterGaze";
import type { SincroFaceMotionSnapshot } from "../../features/gaze/faceTracking/sincroFaceMotionSnapshot";
import {
    cloneFaceMotionSnapshot,
    createDefaultFaceMotionSnapshot,
} from "../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import type { VadStateReport } from "../../features/media/userMedia/userMediaManager";
import type { TelopChannelMessage } from "../../features/rtc/rtcMessage";
import {
    type LiveInputTiming,
    SincroMotionClock,
    type SincroMotionObservationTiming,
} from "../runtime/sincroMotionClock";
import {
    cloneSincroMotionPipelineState,
    type SincroMotionPipelineState,
} from "../runtime/sincroMotionPipelineState";
import {
    applyTelopChannelMessageToAiSpeech,
    applyTextChannelMessageToAiSpeech,
    refreshAiSpeechFromCurrentMora,
} from "./characterBehaviorAiSpeech";
import { applySpeechCancelledToAiSpeech } from "./characterBehaviorAiSpeechCancel";
import {
    applyCharacterBehaviorGazeState,
    refreshStaleCharacterBehaviorGaze,
    setCharacterBehaviorGazeTrackingEnabled,
} from "./characterBehaviorGaze";
import {
    buildCharacterBehaviorSnapshot,
    clonePoseMotionSnapshot,
    createDefaultBehaviorAiSpeechSnapshot,
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorPoseMotionSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "./characterBehaviorSnapshots";
import {
    buildCharacterMotionPolicy,
    deriveCharacterInteractionState,
} from "./characterBehaviorStateDerivation";
import type {
    CharacterBehaviorAiSpeechSnapshot,
    CharacterBehaviorGazeSnapshot,
    CharacterBehaviorSnapshot,
    CharacterBehaviorVadSnapshot,
    CharacterInteractionState,
    CharacterTalkMode,
} from "./characterBehaviorTypes";
import { BEHAVIOR_TIMING } from "./characterBehaviorTypes";
import { applyCharacterBehaviorVadReport } from "./characterBehaviorVad";

export type {
    CharacterBehaviorAiSpeechBeatKind,
    CharacterBehaviorAiSpeechSnapshot,
    CharacterBehaviorGazeSnapshot,
    CharacterBehaviorSnapshot,
    CharacterBehaviorVadSnapshot,
    CharacterInteractionState,
    CharacterMotionPolicySnapshot,
    CharacterMotionPrimaryInput,
    CharacterTalkMode,
} from "./characterBehaviorTypes";

// キャラクター表現が参照する入力状態の集約点。
// ボーン/表情 controller が個別に TalkManager や Gaze を購読し続けるとタイミング調整が分散するため、
// 後続の姿勢・目線・発話同期モーションはこの snapshot を正本として参照する。
export class CharacterBehaviorState {
    private static instance: CharacterBehaviorState;
    /** 実行時だけの入力時計。保存用スナップショットには複製しない。 */
    readonly motionClock = new SincroMotionClock();
    private audioLipSyncReader?: () => AudioLipSyncFrame;
    /** 翻訳音声の解析結果を描画更新時に読み取る。接続終了時はundefinedで解除する。 */
    setAudioLipSyncReader(reader: (() => AudioLipSyncFrame) | undefined): void {
        this.audioLipSyncReader = reader;
    }

    private talkMode: CharacterTalkMode = "chat";
    private talkModeChangedAtMs = performance.now();
    private previousState: CharacterInteractionState = "idle";
    private state: CharacterInteractionState = "idle";
    private stateChangedAtMs = performance.now();
    private errorMessage: string | undefined;
    private readonly errorMessagesBySource = new Map<string, string>();
    private readonly expressionCodeBySpeechId = new Map<number, number>();
    /** 現在の一往復で、相手の発話が終わった描画時計の時刻。 */
    private replyWaitStartedAtMs: number | undefined;
    private pendingRawSpeechStartedAtMs: number | undefined;
    private vad: CharacterBehaviorVadSnapshot = createDefaultBehaviorVadSnapshot();
    private gaze: CharacterBehaviorGazeSnapshot = createDefaultBehaviorGazeSnapshot();
    private faceMotion: SincroFaceMotionSnapshot = createDefaultFaceMotionSnapshot();
    private poseMotion: SincroPoseMotionSnapshot = createDefaultBehaviorPoseMotionSnapshot();
    private sincroMotionPipeline: SincroMotionPipelineState | undefined;
    private aiSpeech: CharacterBehaviorAiSpeechSnapshot = createDefaultBehaviorAiSpeechSnapshot();
    private liveInputSeq = 0;
    private lastLiveInputSource?: string;
    private lastLiveInputAtMs?: number;

    static getManager(): CharacterBehaviorState {
        if (!CharacterBehaviorState.instance) {
            CharacterBehaviorState.instance = new CharacterBehaviorState();
        }
        return CharacterBehaviorState.instance;
    }

    private constructor() {
        TalkManager.getManager().subscribe((event) => {
            this.applyTalkManagerEvent(event);
        });
    }

    applyVadState(report: VadStateReport, nowMs: number = performance.now()): void {
        const update = applyCharacterBehaviorVadReport({
            report,
            currentVad: this.vad,
            pendingRawSpeechStartedAtMs: this.pendingRawSpeechStartedAtMs,
            nowMs,
        });
        if (update.vad.isSpeech) this.replyWaitStartedAtMs = undefined;
        else if (
            this.talkMode === "chat" &&
            !this.errorMessage &&
            !this.aiSpeech.isSpeaking &&
            this.vad.isSpeech &&
            update.vad.lastSpeechEndedAtMs === nowMs
        ) {
            this.replyWaitStartedAtMs = nowMs;
        }
        this.vad = update.vad;
        this.pendingRawSpeechStartedAtMs = update.pendingRawSpeechStartedAtMs;
        this.recordLiveInput("vad", nowMs);
    }

    applyGazeState(
        characterGaze: CharacterGaze,
        detections: Detection[],
        nowMs: number = performance.now(),
    ): void {
        this.gaze = applyCharacterBehaviorGazeState({
            characterGaze,
            detections,
            currentGaze: this.gaze,
            nowMs,
        });
        this.recordLiveInput("gaze", nowMs);
    }

    setGazeTrackingEnabled(enabled: boolean, nowMs: number = performance.now()): void {
        this.gaze = setCharacterBehaviorGazeTrackingEnabled(this.gaze, enabled, nowMs);
    }

    applyFaceMotion(
        snapshot: SincroFaceMotionSnapshot,
        nowMs: number = performance.now(),
        receivedAtPerformanceMs?: number,
    ): void {
        this.faceMotion = cloneFaceMotionSnapshot(snapshot, nowMs);
        if (receivedAtPerformanceMs !== undefined) {
            this.recordLiveInput("face", receivedAtPerformanceMs);
        }
    }

    applyPoseMotion(
        snapshot: SincroPoseMotionSnapshot,
        nowMs: number = performance.now(),
        timing?: SincroMotionObservationTiming | "replay",
    ): void {
        if (timing === "replay") {
            this.motionClock.setReplayTime(nowMs);
            this.lastLiveInputSource = undefined;
            this.lastLiveInputAtMs = undefined;
        } else
            this.motionClock.receive(
                "pose",
                timing ?? {
                    mediaTimeMs: snapshot.lastUpdatedAtMs ?? nowMs,
                    receivedAtPerformanceMs: nowMs,
                },
            );
        if (!snapshot.trackingEnabled || snapshot.degradedToFaceOnly) this.motionClock.reset();
        this.poseMotion = clonePoseMotionSnapshot(snapshot, nowMs);
    }

    /**
     * observe-only pipeline が確定した保存可能 state を character runtime へ渡す。
     *
     * VRM manager はここから `MotionIntentState` と低次元 Hand snapshot だけを読み、MediaPipe raw
     * landmark、Gesture Recognizer raw result、VRM runtime object を production composer 入力へ持ち込まない。
     * clone 不能な contract 外 object が渡された場合は defensive clone が例外を送出し得る。
     */
    applySincroMotionPipelineState(state: SincroMotionPipelineState | undefined): void {
        this.sincroMotionPipeline =
            state === undefined ? undefined : cloneSincroMotionPipelineState(state);
    }

    setTalkMode(mode: string, nowMs: number = performance.now()): void {
        const nextMode = this.normalizeTalkMode(mode);
        if (nextMode === this.talkMode) {
            return;
        }

        this.motionClock.reset();
        this.lastLiveInputSource = undefined;
        this.lastLiveInputAtMs = undefined;
        this.talkMode = nextMode;
        this.talkModeChangedAtMs = nowMs;
        this.replyWaitStartedAtMs = undefined;
        this.vad = createDefaultBehaviorVadSnapshot();
        this.pendingRawSpeechStartedAtMs = undefined;
        this.sincroMotionPipeline = undefined;

        // mode切替直後は古い入力状態を残さない。trackerの実停止/起動はApp層が担当する。
        if (nextMode !== "chat") {
            this.setGazeTrackingEnabled(false, nowMs);
        } else {
            this.setFaceMotionTrackingEnabled(false, nowMs);
            this.setPoseMotionTrackingEnabled(false, nowMs);
        }
        this.update(nowMs);
    }

    setFaceMotionTrackingEnabled(enabled: boolean, nowMs: number = performance.now()): void {
        this.faceMotion = {
            ...this.faceMotion,
            trackingEnabled: enabled,
            detected: enabled ? this.faceMotion.detected : false,
            confidence: enabled ? this.faceMotion.confidence : 0,
            fallbackReason: enabled ? this.faceMotion.fallbackReason : undefined,
            lastUpdatedAtMs: nowMs,
        };
    }

    setPoseMotionTrackingEnabled(enabled: boolean, nowMs: number = performance.now()): void {
        if (!enabled) this.motionClock.reset();
        this.poseMotion = {
            ...this.poseMotion,
            trackingEnabled: enabled,
            detected: enabled ? this.poseMotion.detected : false,
            confidence: enabled ? this.poseMotion.confidence : 0,
            fallbackReason: enabled ? this.poseMotion.fallbackReason : undefined,
            degradedToFaceOnly: enabled ? this.poseMotion.degradedToFaceOnly : false,
            lastUpdatedAtMs: nowMs,
        };
    }

    setError(message: string | undefined, nowMs: number = performance.now()): void {
        if (message === undefined) {
            this.clearErrorSource("general", nowMs);
            return;
        }
        this.setErrorSource("general", message, nowMs);
    }

    setErrorSource(source: string, message: string, nowMs: number = performance.now()): void {
        if (message) {
            this.errorMessagesBySource.set(source, message);
        } else {
            this.errorMessagesBySource.delete(source);
        }
        this.errorMessage = this.currentErrorMessage();
        this.update(nowMs);
    }

    clearErrorSource(source: string, nowMs: number = performance.now()): void {
        this.errorMessagesBySource.delete(source);
        this.errorMessage = this.currentErrorMessage();
        this.update(nowMs);
    }

    update(nowMs: number = performance.now()): CharacterBehaviorSnapshot {
        this.gaze = refreshStaleCharacterBehaviorGaze(this.gaze, nowMs);
        this.aiSpeech = refreshAiSpeechFromCurrentMora({
            currentMora: TalkManager.getManager().currentMora(),
            currentAiSpeech: this.aiSpeech,
            expressionCodeBySpeechId: this.expressionCodeBySpeechId,
            nowMs,
        });
        if (
            this.errorMessage ||
            this.aiSpeech.isSpeaking ||
            (this.replyWaitStartedAtMs !== undefined &&
                nowMs - this.replyWaitStartedAtMs >= BEHAVIOR_TIMING.replyWaitLimitMs)
        ) {
            this.replyWaitStartedAtMs = undefined;
        }
        const nextState = this.deriveState(nowMs);
        if (nextState !== this.state) {
            this.previousState = this.state;
            this.state = nextState;
            this.stateChangedAtMs = nowMs;
        }
        return this.getSnapshot(nowMs);
    }

    getSnapshot(nowMs: number = performance.now()): CharacterBehaviorSnapshot {
        const motionPolicy = this.buildMotionPolicy(nowMs);
        return buildCharacterBehaviorSnapshot({
            talkMode: this.talkMode,
            motionPolicy,
            state: this.state,
            previousState: this.previousState,
            stateChangedAtMs: this.stateChangedAtMs,
            nowMs,
            vad: this.vad,
            gaze: this.gaze,
            faceMotion: this.faceMotion,
            poseMotion: this.poseMotion,
            sincroMotionPipeline: this.sincroMotionPipeline,
            audioLipSyncFrame:
                this.talkMode === "translate" ? this.audioLipSyncReader?.() : undefined,
            aiSpeech: this.aiSpeech,
            errorMessage: this.errorMessage,
        });
    }

    /** ライブ入力の最新受領時刻（performance.now 基準）を返す。再生モード時は undefined。 */
    latestLiveInputTiming(): LiveInputTiming | undefined {
        if (this.motionClock.isReplay()) return undefined;
        const clockInput = this.motionClock.latestLiveInput();
        const directInput =
            this.lastLiveInputSource !== undefined && this.lastLiveInputAtMs !== undefined
                ? {
                      key: `behavior:${this.lastLiveInputSource}:${this.liveInputSeq}`,
                      receivedAtPerformanceMs: this.lastLiveInputAtMs,
                  }
                : undefined;
        if (!clockInput) return directInput;
        if (!directInput) return clockInput;
        return clockInput.receivedAtPerformanceMs > directInput.receivedAtPerformanceMs
            ? clockInput
            : directInput;
    }

    private recordLiveInput(source: string, receivedAtPerformanceMs: number): void {
        if (this.motionClock.isReplay() || !Number.isFinite(receivedAtPerformanceMs)) return;
        this.liveInputSeq += 1;
        this.lastLiveInputSource = source;
        this.lastLiveInputAtMs = receivedAtPerformanceMs;
    }

    private applyTalkManagerEvent(event: TalkManagerEvent): void {
        const nowMs = performance.now();
        if (event.type === "session_started") {
            // 継続通知や本文より先に来たモーラから、前の接続の母音や表情を復元させない。
            this.expressionCodeBySpeechId.clear();
            this.replyWaitStartedAtMs = undefined;
            this.lastLiveInputSource = undefined;
            this.lastLiveInputAtMs = undefined;
            this.aiSpeech = {
                ...createDefaultBehaviorAiSpeechSnapshot(),
                sessionGeneration: event.generation,
            };
            return;
        }
        if (event.type === "speech_cancelled") {
            this.aiSpeech = applySpeechCancelledToAiSpeech({
                speechId: event.speechId,
                currentAiSpeech: this.aiSpeech,
                nowMs,
            });
            this.recordLiveInput("telop", nowMs);
            return;
        }
        if (event.type === "text_channel_message") {
            this.aiSpeech = applyTextChannelMessageToAiSpeech({
                message: event.message,
                currentAiSpeech: this.aiSpeech,
                expressionCodeBySpeechId: this.expressionCodeBySpeechId,
                nowMs,
            });
            this.recordLiveInput("text", nowMs);
            return;
        }
        this.applyTelopChannelMessage(event.message, nowMs);
        this.recordLiveInput("telop", nowMs);
    }

    private applyTelopChannelMessage(message: TelopChannelMessage, nowMs: number): void {
        this.replyWaitStartedAtMs = undefined;
        this.aiSpeech = applyTelopChannelMessageToAiSpeech({
            message,
            currentMora: TalkManager.getManager().currentMora(),
            currentAiSpeech: this.aiSpeech,
            expressionCodeBySpeechId: this.expressionCodeBySpeechId,
            nowMs,
        });
    }

    private deriveState(nowMs: number): CharacterInteractionState {
        return deriveCharacterInteractionState({
            talkMode: this.talkMode,
            errorMessage: this.errorMessage,
            audioLipSyncFrame:
                this.talkMode === "translate" ? this.audioLipSyncReader?.() : undefined,
            aiSpeech: this.aiSpeech,
            vad: this.vad,
            gaze: this.gaze,
            faceMotion: this.faceMotion,
            replyWaitStartedAtMs: this.replyWaitStartedAtMs,
            nowMs,
        });
    }

    private buildMotionPolicy(nowMs: number) {
        return buildCharacterMotionPolicy({
            talkMode: this.talkMode,
            talkModeChangedAtMs: this.talkModeChangedAtMs,
            poseMotion: this.poseMotion,
            nowMs,
        });
    }

    private normalizeTalkMode(mode: string): CharacterTalkMode {
        return mode === "sincro" || mode === "translate" ? mode : "chat";
    }

    private currentErrorMessage(): string | undefined {
        const first = this.errorMessagesBySource.values().next();
        return first.done ? undefined : first.value;
    }
}
