import { MathUtils } from "three";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";
import { BEHAVIOR_TIMING } from "./characterBehaviorTypes";
import {
    EYE_BEHAVIOR_CONFIG,
    type EyeTarget,
    THINKING_AVERSION_PRESETS,
} from "./eyeBehaviorValues";

/** 視線目標計算でフレーム間をまたいで保持するマイクロサッカードと思考視線外しの状態。 */
export type EyeTargetRuntimeState = {
    microsaccade: EyeTarget;
    nextMicrosaccadeAtMs: number;
    random: () => number;
    activeThinkingEpisodeKey: number | undefined;
    thinkingAversionOffset: EyeTarget;
    lastThinkingAversionIndex: number | undefined;
};

type UpdateEyeTargetOptions = {
    snapshot: CharacterBehaviorSnapshot;
    nowMs: number;
    state: EyeTargetRuntimeState;
};

/** 視線目標計算の実行時状態を生成する。テストでは `random` を注入して決定的にできる。 */
export function createEyeTargetRuntimeState(
    nowMs: number = performance.now(),
    random: () => number = Math.random,
): EyeTargetRuntimeState {
    return {
        microsaccade: { x: 0, y: 0 },
        nextMicrosaccadeAtMs: nowMs + 900,
        random,
        activeThinkingEpisodeKey: undefined,
        thinkingAversionOffset: THINKING_AVERSION_PRESETS[0],
        lastThinkingAversionIndex: undefined,
    };
}

export function updateEyeTarget(options: UpdateEyeTargetOptions): EyeTarget {
    const { snapshot, nowMs, state } = options;
    const baseTarget =
        snapshot.motionPolicy.allowGazeMotion && snapshot.gaze.detected
            ? { x: snapshot.gaze.targetX, y: snapshot.gaze.targetY }
            : { x: 0.5, y: 0.5 };
    const aversion = replyWaitOffset(snapshot, nowMs, state);
    const microsaccade = updateMicrosaccade(snapshot, nowMs, state);
    const aiSpeechOffset = getAiSpeechEyeOffset(snapshot);

    return {
        x: MathUtils.clamp(
            baseTarget.x + aversion.x + microsaccade.x + aiSpeechOffset.x,
            0.34,
            0.66,
        ),
        y: MathUtils.clamp(
            baseTarget.y + aversion.y + microsaccade.y + aiSpeechOffset.y,
            0.38,
            0.62,
        ),
    };
}

function getAiSpeechEyeOffset(snapshot: CharacterBehaviorSnapshot): EyeTarget {
    if (!snapshot.motionPolicy.allowAiSpeechGesture || !snapshot.aiSpeech.isSpeaking) {
        return { x: 0, y: 0 };
    }
    switch (snapshot.aiSpeech.expressionCode) {
        case 2:
            return { x: -0.012, y: 0.018 };
        case 3:
            return { x: 0, y: -0.006 };
        case 4:
            return { x: 0.01, y: -0.012 };
        case 5:
            return { x: 0, y: -0.02 };
        case 1:
            return { x: 0.008, y: -0.004 };
        default:
            return { x: 0, y: -0.004 };
    }
}

/**
 * 聞き終わりは相手へ目を残し、間が空いた一往復だけ視線を外す。
 * 同じ思考区間中は選んだ方向を保ち、次の思考区間に入るときは直前と異なる方向を選ぶ。
 */
function replyWaitOffset(
    snapshot: CharacterBehaviorSnapshot,
    nowMs: number,
    state: EyeTargetRuntimeState,
): EyeTarget {
    const episodeKey = snapshot.vad.lastSpeechEndedAtMs ?? snapshot.stateChangedAtMs;
    const isThinkingAversion =
        snapshot.motionPolicy.allowThinkingAversion &&
        snapshot.state === "thinking" &&
        nowMs - episodeKey >= BEHAVIOR_TIMING.replyGazeDelayMs;
    if (!isThinkingAversion) {
        state.activeThinkingEpisodeKey = undefined;
        return { x: 0, y: 0 };
    }
    if (state.activeThinkingEpisodeKey !== episodeKey) {
        const nextIndex = selectNextThinkingAversionIndex(
            state.lastThinkingAversionIndex,
            state.random,
        );
        state.activeThinkingEpisodeKey = episodeKey;
        state.lastThinkingAversionIndex = nextIndex;
        state.thinkingAversionOffset = THINKING_AVERSION_PRESETS[nextIndex];
    }
    return state.thinkingAversionOffset;
}

function selectNextThinkingAversionIndex(
    previousIndex: number | undefined,
    random: () => number,
): number {
    if (previousIndex === undefined || THINKING_AVERSION_PRESETS.length <= 1) {
        // 初回の思考区間は既定の左上方向から始め、以降の区間で方向を切り替える。
        return 0;
    }
    const candidateCount = THINKING_AVERSION_PRESETS.length - 1;
    const raw = random();
    const u = Number.isFinite(raw) ? MathUtils.clamp(raw, 0, 1 - 1e-6) : 0;
    const pick = Math.floor(u * candidateCount);
    return pick >= previousIndex ? pick + 1 : pick;
}

function updateMicrosaccade(
    snapshot: CharacterBehaviorSnapshot,
    nowMs: number,
    state: EyeTargetRuntimeState,
): EyeTarget {
    if (nowMs < state.nextMicrosaccadeAtMs) {
        return state.microsaccade;
    }
    const stateIntervalScale = snapshot.state === "user_speaking" ? 1.45 : 1;
    const amplitude =
        snapshot.state === "user_speaking" || snapshot.state === "attending"
            ? EYE_BEHAVIOR_CONFIG.attentionMicrosaccadeAmplitude
            : EYE_BEHAVIOR_CONFIG.microsaccadeAmplitude;
    state.microsaccade = {
        x: randomRange(-amplitude, amplitude, state.random),
        y: randomRange(-amplitude * 0.65, amplitude * 0.65, state.random),
    };
    state.nextMicrosaccadeAtMs = nowMs + randomRange(720, 1800, state.random) * stateIntervalScale;
    return state.microsaccade;
}

function randomRange(min: number, max: number, random: () => number): number {
    const raw = random();
    const u = Number.isFinite(raw) ? MathUtils.clamp(raw, 0, 1) : 0.5;
    return min + (max - min) * u;
}
