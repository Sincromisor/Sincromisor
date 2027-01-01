import type { AudioLipSyncFrame } from "../../features/audio/audioLipSync/audioLipSyncFrame";
import type { SincroFaceMotionSnapshot } from "../../features/gaze/faceTracking/sincroFaceMotionSnapshot";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import type { ChatMessage, TelopChannelMessage } from "../../features/rtc/rtcMessage";
import type { SincroMotionPipelineState } from "../runtime/sincroMotionPipelineState";

export type CharacterInteractionState =
    | "idle"
    | "attending"
    | "user_speaking"
    | "thinking"
    | "ai_speaking"
    | "face_lost"
    | "error_or_disconnected";

export type CharacterTalkMode = "chat" | "sincro" | "translate";

export type CharacterMotionPrimaryInput = "gaze" | "faceMotion";

export type CharacterMotionPolicySnapshot = {
    talkMode: CharacterTalkMode;
    primaryInput: CharacterMotionPrimaryInput;
    neutralTransition: boolean;
    allowGazeMotion: boolean;
    allowFaceRetarget: boolean;
    allowPoseRetarget: boolean;
    allowAiSpeechGesture: boolean;
    allowAiLipSync: boolean;
    allowAiEmotion: boolean;
    allowThinkingAversion: boolean;
    idleMotionScale: number;
};

export type CharacterBehaviorVadSnapshot = {
    isSpeech: boolean;
    rawIsSpeech: boolean;
    rms: number;
    peak: number;
    envelopeRms: number;
    envelopePeak: number;
    speechStartedAtMs?: number;
    lastSpeechEndedAtMs?: number;
    lastSpeechDurationMs: number;
    lastSpeechAtMs?: number;
    lastUpdatedAtMs?: number;
};

export type CharacterBehaviorGazeSnapshot = {
    trackingEnabled: boolean;
    detected: boolean;
    rawDetected: boolean;
    targetX: number;
    targetY: number;
    facing: number;
    detectionCount: number;
    lastDetectedAtMs?: number;
    lastUpdatedAtMs?: number;
};

export type CharacterBehaviorAiSpeechSnapshot = {
    /** 接続ごとに再利用される発話IDやメッセージIDを描画側で区別する。 */
    sessionGeneration: number;
    isSpeaking: boolean;
    speechId?: number;
    currentMoraId?: number;
    /** 現在のモーラが有効な描画時計の期限（ミリ秒）。再バッファ復帰時の継続判定に使う。 */
    currentMoraDeadlineMs?: number;
    expressionCode?: number;
    currentVowel?: string;
    currentText?: string;
    currentLengthSeconds: number;
    /** 再生中AI音声の実効音量（RMS、0〜1目安）。未供給または非有限時は口形へ音量変調を掛けない。 */
    speechVolumeRms?: number;
    beatId: number;
    beatKind?: CharacterBehaviorAiSpeechBeatKind;
    beatText?: string;
    beatIntensity: number;
    lastBeatAtMs?: number;
    lastTextMessage?: ChatMessage;
    lastTelopMessage?: TelopChannelMessage;
    lastStartedAtMs?: number;
    lastUpdatedAtMs?: number;
    lastEndedAtMs?: number;
};

export type CharacterBehaviorAiSpeechBeatKind =
    "speech_start" | "cadence" | "phrase" | "punctuation";

export type CharacterBehaviorSnapshot = {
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

export const BEHAVIOR_TIMING = {
    vadAttack: 0.45,
    vadRelease: 0.12,
    vadOnsetDebounceMs: 240,
    vadMinimumMeaningfulSpeechMs: 650,
    vadSpeechHoldMs: 420,
    aiSpeechHoldMs: 360,
    aiSpeechCadenceBeatMs: 680,
    aiSpeechPhrasePauseSeconds: 0.24,
    // 聞き終わりから視線を外すまでの間と、無応答でも正面に戻る上限。
    replyGazeDelayMs: 850,
    replyWaitLimitMs: 6000,
    gazeStaleMs: 1200,
    modeNeutralTransitionMs: 420,
} as const;
