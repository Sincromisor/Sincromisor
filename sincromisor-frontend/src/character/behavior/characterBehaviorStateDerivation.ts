import type { AudioLipSyncFrame } from "../../features/audio/audioLipSync/audioLipSyncFrame";
import type { SincroFaceMotionSnapshot } from "../../features/gaze/faceTracking/sincroFaceMotionSnapshot";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import {
    BEHAVIOR_TIMING,
    type CharacterBehaviorAiSpeechSnapshot,
    type CharacterBehaviorGazeSnapshot,
    type CharacterBehaviorVadSnapshot,
    type CharacterInteractionState,
    type CharacterMotionPolicySnapshot,
    type CharacterTalkMode,
} from "./characterBehaviorTypes";

type DeriveCharacterInteractionStateOptions = {
    talkMode: CharacterTalkMode;
    errorMessage?: string;
    audioLipSyncFrame?: AudioLipSyncFrame;
    aiSpeech: CharacterBehaviorAiSpeechSnapshot;
    vad: CharacterBehaviorVadSnapshot;
    gaze: CharacterBehaviorGazeSnapshot;
    faceMotion: SincroFaceMotionSnapshot;
    replyWaitStartedAtMs?: number;
    nowMs: number;
};

type BuildCharacterMotionPolicyOptions = {
    talkMode: CharacterTalkMode;
    talkModeChangedAtMs: number;
    poseMotion: SincroPoseMotionSnapshot;
    nowMs: number;
};

export function deriveCharacterInteractionState(
    options: DeriveCharacterInteractionStateOptions,
): CharacterInteractionState {
    if (options.errorMessage) {
        return "error_or_disconnected";
    }
    const speaking =
        options.audioLipSyncFrame || options.talkMode === "translate"
            ? options.audioLipSyncFrame?.speaking
            : options.talkMode === "chat" && options.aiSpeech.isSpeaking;
    if (speaking) {
        return "ai_speaking";
    }
    if (options.vad.isSpeech) {
        return "user_speaking";
    }
    if (options.talkMode === "chat" && options.replyWaitStartedAtMs !== undefined) {
        return "thinking";
    }
    if (options.talkMode === "chat" && options.gaze.trackingEnabled && !options.gaze.detected) {
        return "face_lost";
    }
    if (
        options.talkMode !== "chat" &&
        options.faceMotion.trackingEnabled &&
        !options.faceMotion.detected
    ) {
        return "face_lost";
    }
    if (options.talkMode === "chat" && options.gaze.detected) {
        return "attending";
    }
    if (options.talkMode !== "chat" && options.faceMotion.detected) {
        return "attending";
    }
    return "idle";
}

/** 対話モードと現在の追従状態から、競合する動作入力の適用可否を決定する。 */
export function buildCharacterMotionPolicy(
    options: BuildCharacterMotionPolicyOptions,
): CharacterMotionPolicySnapshot {
    const neutralTransition =
        options.nowMs - options.talkModeChangedAtMs <= BEHAVIOR_TIMING.modeNeutralTransitionMs;
    if (options.talkMode !== "chat") {
        return {
            talkMode: options.talkMode,
            primaryInput: "faceMotion",
            neutralTransition,
            allowGazeMotion: false,
            allowFaceRetarget: true,
            allowPoseRetarget:
                options.poseMotion.trackingEnabled && !options.poseMotion.degradedToFaceOnly,
            allowAiSpeechGesture: false,
            allowAiLipSync: options.talkMode === "sincro",
            allowAiEmotion: false,
            allowThinkingAversion: false,
            idleMotionScale: neutralTransition ? 0.25 : 0.42,
        };
    }
    return {
        talkMode: "chat",
        primaryInput: "gaze",
        neutralTransition,
        allowGazeMotion: true,
        allowFaceRetarget: false,
        allowPoseRetarget: false,
        allowAiSpeechGesture: !neutralTransition,
        allowAiLipSync: !neutralTransition,
        allowAiEmotion: !neutralTransition,
        allowThinkingAversion: !neutralTransition,
        idleMotionScale: neutralTransition ? 0.35 : 1,
    };
}
