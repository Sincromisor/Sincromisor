import type { AudioLipSyncFrame } from "../../features/audio/audioLipSync/audioLipSyncFrame";
import type { SincroFaceMotionSnapshot } from "../../features/gaze/faceTracking/sincroFaceMotionSnapshot";
import { cloneFaceMotionSnapshot } from "../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import type {
    SincroPoseArmMotionSnapshot,
    SincroPoseMotionSnapshot,
} from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import { DEFAULT_SINCRO_POSE_MOTION_SNAPSHOT } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import {
    cloneSincroMotionPipelineState,
    type SincroMotionPipelineState,
} from "../runtime/sincroMotionPipelineState";
import type {
    CharacterBehaviorAiSpeechSnapshot,
    CharacterBehaviorGazeSnapshot,
    CharacterBehaviorSnapshot,
    CharacterBehaviorVadSnapshot,
    CharacterInteractionState,
    CharacterMotionPolicySnapshot,
    CharacterTalkMode,
} from "./characterBehaviorTypes";

type BuildCharacterBehaviorSnapshotOptions = {
    talkMode: CharacterTalkMode;
    motionPolicy: CharacterMotionPolicySnapshot;
    state: CharacterInteractionState;
    previousState: CharacterInteractionState;
    stateChangedAtMs: number;
    nowMs: number;
    vad: CharacterBehaviorVadSnapshot;
    gaze: CharacterBehaviorGazeSnapshot;
    faceMotion: SincroFaceMotionSnapshot;
    poseMotion: SincroPoseMotionSnapshot;
    sincroMotionPipeline?: SincroMotionPipelineState;
    audioLipSyncFrame?: AudioLipSyncFrame;
    aiSpeech: CharacterBehaviorAiSpeechSnapshot;
    errorMessage?: string;
};

export function createDefaultBehaviorVadSnapshot(): CharacterBehaviorVadSnapshot {
    return {
        isSpeech: false,
        rawIsSpeech: false,
        rms: 0,
        peak: 0,
        envelopeRms: 0,
        envelopePeak: 0,
        lastSpeechDurationMs: 0,
    };
}

export function createDefaultBehaviorGazeSnapshot(): CharacterBehaviorGazeSnapshot {
    return {
        trackingEnabled: false,
        detected: false,
        rawDetected: false,
        targetX: 0.5,
        targetY: 0.5,
        facing: 0.5,
        detectionCount: 0,
    };
}

export function createDefaultBehaviorPoseMotionSnapshot(): SincroPoseMotionSnapshot {
    return clonePoseMotionSnapshot(DEFAULT_SINCRO_POSE_MOTION_SNAPSHOT);
}

export function createDefaultBehaviorAiSpeechSnapshot(): CharacterBehaviorAiSpeechSnapshot {
    return {
        sessionGeneration: 0,
        isSpeaking: false,
        currentLengthSeconds: 0,
        beatId: 0,
        beatIntensity: 0,
    };
}

export function buildCharacterBehaviorSnapshot(
    options: BuildCharacterBehaviorSnapshotOptions,
): CharacterBehaviorSnapshot {
    return {
        talkMode: options.talkMode,
        motionPolicy: options.motionPolicy,
        state: options.state,
        previousState: options.previousState,
        stateChangedAtMs: options.stateChangedAtMs,
        nowMs: options.nowMs,
        vad: { ...options.vad },
        gaze: { ...options.gaze },
        faceMotion: cloneFaceMotionSnapshot(options.faceMotion),
        poseMotion: clonePoseMotionSnapshot(options.poseMotion),
        sincroMotionPipeline:
            options.sincroMotionPipeline === undefined
                ? undefined
                : cloneSincroMotionPipelineState(options.sincroMotionPipeline),
        audioLipSyncFrame: options.audioLipSyncFrame && { ...options.audioLipSyncFrame },
        // 音声解析中は目や頭の発話動作も受信音声に合わせ、モーラや拍は作らない。
        aiSpeech: {
            ...options.aiSpeech,
            isSpeaking:
                options.talkMode === "chat" && options.audioLipSyncFrame
                    ? options.audioLipSyncFrame.speaking
                    : options.aiSpeech.isSpeaking,
        },
        errorMessage: options.errorMessage,
    };
}

export function clonePoseMotionSnapshot(
    snapshot: SincroPoseMotionSnapshot,
    nowMs?: number,
): SincroPoseMotionSnapshot {
    return {
        ...snapshot,
        upperBody: { ...snapshot.upperBody },
        leftArm: clonePoseArmMotion(snapshot.leftArm),
        rightArm: clonePoseArmMotion(snapshot.rightArm),
        lastUpdatedAtMs: snapshot.lastUpdatedAtMs ?? nowMs,
    };
}

export function clonePoseArmMotion(
    snapshot: SincroPoseArmMotionSnapshot,
): SincroPoseArmMotionSnapshot {
    return {
        ...snapshot,
        targets: {
            shoulder: { ...snapshot.targets.shoulder },
            elbow: { ...snapshot.targets.elbow },
            wrist: { ...snapshot.targets.wrist },
        },
    };
}
