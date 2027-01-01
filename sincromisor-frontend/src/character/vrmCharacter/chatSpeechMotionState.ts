/**
 * 通常会話（`chat`）モードにおける AI 発話の姿勢ブレンドとジェスチャービート状態を管理する。
 *
 * 発話有無をアタック / リリースの指数平滑でブレンドしつつ、`beatId` の更新ごとに
 * 非対称カーブ（予備動作 → 到達 → 緩やかな戻り）のビートを発生させる。
 * ビート波形は体幹・上腕・前腕・手首で遅延秒数と持続時間を分け、フォロースルーの余韻を作る。
 */
import type { CharacterBehaviorAiSpeechBeatKind } from "../behavior/characterBehaviorTypes";
import {
    type ArmSpeechExpressionProfile,
    getArmSpeechExpressionProfile,
} from "./armBoneSpeechGesture";
import { CHARACTER_IDLE_MOTION_CONFIG } from "./characterMotionConfig";
import {
    type AiSpeechExpressionMotionProfile,
    getAiSpeechExpressionMotionProfile,
} from "./characterMotionExpression";
import {
    evaluateSpeechBeatEnvelope,
    getBeatDurationScale,
    getBeatKindScale,
    mixBeatHash,
    resolveSupportWeight,
} from "./chatSpeechBeatCurve";

export { evaluateSpeechBeatEnvelope } from "./chatSpeechBeatCurve";

/** 姿勢合成の入力境界から渡される `chat` モードの AI 発話情報。 */
export type ChatAiSpeechInput = {
    isSpeaking: boolean;
    expressionCode?: number;
    beatId: number;
    beatKind?: CharacterBehaviorAiSpeechBeatKind;
    beatIntensity: number;
    allowAiSpeechGesture: boolean;
};

/** 片腕の上腕・前腕・手首へ渡す位相差付きジェスチャー強度（目安 `[-0.2, 1]`）。 */
export type ChatArmGestureVector = {
    upperArm: number;
    lowerArm: number;
    hand: number;
};

/** 体幹・肩および左右腕の計算層が共有する、現在フレームの AI 発話モーション値。 */
export type ChatSpeechMotionSample = {
    aiSpeaking: number;
    aiGesture: number;
    aiSpeechBeatDirection: -1 | 1;
    leftArmGesture: ChatArmGestureVector;
    rightArmGesture: ChatArmGestureVector;
    torsoExpression: AiSpeechExpressionMotionProfile;
    armExpression: ArmSpeechExpressionProfile;
};

type ActiveSpeechBeat = {
    elapsedSeconds: number;
    intensity: number;
    dominantSide: -1 | 1;
    supportWeight: number;
    durationScale: number;
};

const MAX_ACTIVE_BEATS = 3;
const MAX_SAME_SIDE_STREAK = 2;
const SPEAKING_SNAP_EPSILON = 1e-6;

/**
 * AI 発話状態の平滑ブレンドと重畳可能なジェスチャービートを保持する。
 *
 * 連続ビートを最大 `MAX_ACTIVE_BEATS` 件まで重ねることで、前のビートの余韻を断ち切らずに
 * 次のビートと利き側へ滑らかに移行する。モデル交換・時計巻き戻し時は `reset()` で破棄する。
 */
export class ChatSpeechMotionState {
    private speakingBlend = 0;
    private lastBeatId = 0;
    private lastSide: -1 | 1 = 1;
    private sameSideStreak = 0;
    private activeBeats: ActiveSpeechBeat[] = [];

    /** 保持している発話ブレンド・ビート履歴・左右連続記録を初期化する。 */
    reset(): void {
        this.speakingBlend = 0;
        this.lastBeatId = 0;
        this.lastSide = 1;
        this.sameSideStreak = 0;
        this.activeBeats = [];
    }

    /** 現在フレームの発話入力と経過時間差（秒）から体幹・腕用の発話モーション値を返す。 */
    update(input: ChatAiSpeechInput | undefined, deltaSeconds: number): ChatSpeechMotionSample {
        const safeDelta = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0;
        const torsoExpression = getAiSpeechExpressionMotionProfile(input?.expressionCode);
        const armExpression = getArmSpeechExpressionProfile(input?.expressionCode);
        const isSpeaking = input?.isSpeaking ?? false;

        this.updateSpeakingBlend(isSpeaking, safeDelta);
        this.advanceBeats(safeDelta);

        if (!input?.allowAiSpeechGesture) {
            // ポリシーで発話ジェスチャーが禁止された場合は残存ビートも即座に破棄する。
            this.activeBeats = [];
            return createZeroSample(
                this.speakingBlend,
                this.lastSide,
                torsoExpression,
                armExpression,
            );
        }

        if (shouldTriggerBeat(input, this.lastBeatId)) {
            this.lastBeatId = input.beatId;
            this.pushBeat(input, armExpression);
        }

        return this.sampleActiveBeats(isSpeaking, torsoExpression, armExpression);
    }

    private updateSpeakingBlend(isSpeaking: boolean, deltaSeconds: number): void {
        if (deltaSeconds <= 0) {
            return;
        }
        const config = CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking;
        const target = isSpeaking ? 1 : 0;
        const tau = isSpeaking ? config.attackSeconds : config.releaseSeconds;
        const alpha = 1 - Math.exp(-deltaSeconds / tau);
        this.speakingBlend += (target - this.speakingBlend) * alpha;
        if (target === 0 && Math.abs(this.speakingBlend) < SPEAKING_SNAP_EPSILON) {
            this.speakingBlend = 0;
        }
    }

    private advanceBeats(deltaSeconds: number): void {
        const arms = CHARACTER_IDLE_MOTION_CONFIG.arms;
        const nextBeats: ActiveSpeechBeat[] = [];
        for (const beat of this.activeBeats) {
            const elapsedSeconds = beat.elapsedSeconds + deltaSeconds;
            const maxEndSeconds =
                (arms.speechHandDelaySeconds + arms.speechHandDurationSeconds) * beat.durationScale;
            if (elapsedSeconds < maxEndSeconds) {
                nextBeats.push({ ...beat, elapsedSeconds });
            }
        }
        this.activeBeats = nextBeats;
    }

    private pushBeat(input: ChatAiSpeechInput, armExpression: ArmSpeechExpressionProfile): void {
        const dominantSide = this.pickDominantSide(input.beatId);
        const intensity = clampUnit(
            input.beatIntensity * armExpression.intensityScale * getBeatKindScale(input.beatKind),
        );
        this.activeBeats.push({
            elapsedSeconds: 0,
            intensity,
            dominantSide,
            supportWeight: resolveSupportWeight(input.beatId),
            durationScale: getBeatDurationScale(input.beatKind),
        });
        if (this.activeBeats.length > MAX_ACTIVE_BEATS) {
            this.activeBeats.splice(0, this.activeBeats.length - MAX_ACTIVE_BEATS);
        }
    }

    /** 単純な毎回の交互反転を避けつつ、同一側の過度な連続を抑制して決定論的に利き側を選ぶ。 */
    private pickDominantSide(beatId: number): -1 | 1 {
        const preferred: -1 | 1 = (mixBeatHash(beatId, 17) & 1) === 0 ? 1 : -1;
        let chosen = preferred;
        if (preferred === this.lastSide && this.sameSideStreak >= MAX_SAME_SIDE_STREAK) {
            chosen = this.lastSide === 1 ? -1 : 1;
        }
        if (chosen === this.lastSide) {
            this.sameSideStreak += 1;
        } else {
            this.lastSide = chosen;
            this.sameSideStreak = 1;
        }
        return chosen;
    }

    private sampleActiveBeats(
        isSpeaking: boolean,
        torsoExpression: AiSpeechExpressionMotionProfile,
        armExpression: ArmSpeechExpressionProfile,
    ): ChatSpeechMotionSample {
        // 発話終了直後はビートを即切りせず、減衰中の speakingBlend を下限付きで掛けて余韻を残す。
        const tailAttenuation = isSpeaking ? 1 : Math.max(0.25, this.speakingBlend);
        const accum = {
            torso: 0,
            leftUpper: 0,
            leftLower: 0,
            leftHand: 0,
            rightUpper: 0,
            rightLower: 0,
            rightHand: 0,
        };
        for (const beat of this.activeBeats) {
            accumulateBeatSample(accum, beat, tailAttenuation);
        }
        return {
            aiSpeaking: this.speakingBlend,
            aiGesture: clampGesture(accum.torso),
            aiSpeechBeatDirection: this.lastSide,
            leftArmGesture: {
                upperArm: clampGesture(accum.leftUpper),
                lowerArm: clampGesture(accum.leftLower),
                hand: clampGesture(accum.leftHand),
            },
            rightArmGesture: {
                upperArm: clampGesture(accum.rightUpper),
                lowerArm: clampGesture(accum.rightLower),
                hand: clampGesture(accum.rightHand),
            },
            torsoExpression,
            armExpression,
        };
    }
}

type BeatAccum = {
    torso: number;
    leftUpper: number;
    leftLower: number;
    leftHand: number;
    rightUpper: number;
    rightLower: number;
    rightHand: number;
};

function accumulateBeatSample(accum: BeatAccum, beat: ActiveSpeechBeat, tail: number): void {
    const arms = CHARACTER_IDLE_MOTION_CONFIG.arms;
    const scale = beat.intensity * tail;
    const duration = beat.durationScale;
    const upperEnv =
        evaluateSpeechBeatEnvelope(
            beat.elapsedSeconds / (arms.speechGestureDurationSeconds * duration),
        ) * scale;
    const torsoEnv =
        evaluateSpeechBeatEnvelope(
            (beat.elapsedSeconds - arms.speechTorsoDelaySeconds) /
                (arms.speechGestureDurationSeconds * duration),
        ) * scale;
    const lowerEnv =
        evaluateSpeechBeatEnvelope(
            (beat.elapsedSeconds - arms.speechLowerArmDelaySeconds) /
                (arms.speechLowerArmDurationSeconds * duration),
        ) * scale;
    const handEnv =
        evaluateSpeechBeatEnvelope(
            (beat.elapsedSeconds - arms.speechHandDelaySeconds) /
                (arms.speechHandDurationSeconds * duration),
        ) * scale;
    const leftWeight = beat.dominantSide < 0 ? 1 : beat.supportWeight;
    const rightWeight = beat.dominantSide > 0 ? 1 : beat.supportWeight;
    accum.torso += torsoEnv;
    accum.leftUpper += upperEnv * leftWeight;
    accum.leftLower += lowerEnv * leftWeight;
    accum.leftHand += handEnv * leftWeight;
    accum.rightUpper += upperEnv * rightWeight;
    accum.rightLower += lowerEnv * rightWeight;
    accum.rightHand += handEnv * rightWeight;
}

function createZeroSample(
    aiSpeaking: number,
    aiSpeechBeatDirection: -1 | 1,
    torsoExpression: AiSpeechExpressionMotionProfile,
    armExpression: ArmSpeechExpressionProfile,
): ChatSpeechMotionSample {
    return {
        aiSpeaking,
        aiGesture: 0,
        aiSpeechBeatDirection,
        leftArmGesture: { upperArm: 0, lowerArm: 0, hand: 0 },
        rightArmGesture: { upperArm: 0, lowerArm: 0, hand: 0 },
        torsoExpression,
        armExpression,
    };
}

function shouldTriggerBeat(input: ChatAiSpeechInput, lastBeatId: number): boolean {
    return (
        input.allowAiSpeechGesture &&
        input.isSpeaking &&
        input.beatId !== lastBeatId &&
        input.beatIntensity > 0
    );
}

function clampUnit(value: number): number {
    return Math.max(0, Math.min(1, value));
}

function clampGesture(value: number): number {
    return Math.max(-0.5, Math.min(1, value));
}
