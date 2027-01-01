import { CHARACTER_IDLE_MOTION_CONFIG } from "../vrmCharacter/characterMotionConfig";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorTypes";

type ListeningInput = Pick<CharacterBehaviorSnapshot, "vad" | "gaze" | "state">;

/** 胸の傾き、うなずきの強さ、体幹全体の左右回転（ラジアン）。 */
export type ListeningPosture = { listening: number; nod: number; yaw: number };

/** 描画間隔に応じて傾聴へ移り、発話の終端ごとに一度だけうなずきを予約する。 */
export class ChatListeningPosture {
    private lean = 0;
    private yaw = 0;
    private lastEnd?: number;
    private nodStart?: number;
    private nextNodAt = -Infinity;

    update(input: ListeningInput, nowMs: number, deltaSeconds: number): ListeningPosture {
        const { vad, gaze, state } = input;
        const config = CHARACTER_IDLE_MOTION_CONFIG.listening;
        const listening = state === "user_speaking" && vad.isSpeech;
        const alpha =
            1 -
            Math.exp(-deltaSeconds / (listening ? config.attackSeconds : config.releaseSeconds));
        this.lean += (Number(listening) - this.lean) * alpha;
        // 頭部と同じ左右規約を使い、目が相手を捉えた後から胴を追従させる。
        const direction = gaze.detected ? Math.max(-1, Math.min(1, (0.5 - gaze.targetX) * 2)) : 0;
        this.yaw +=
            ((listening ? direction * this.lean * config.turnYawRad : 0) - this.yaw) * alpha;

        const ended = vad.lastSpeechEndedAtMs;
        const canNod =
            !vad.isSpeech && state !== "ai_speaking" && state !== "error_or_disconnected";
        if (!canNod) this.nodStart = undefined;
        if (ended !== undefined && ended !== this.lastEnd) {
            this.lastEnd = ended;
            const start = ended + config.nodDelayMs;
            if (
                canNod &&
                vad.lastSpeechDurationMs >= config.nodMinimumSpeechMs &&
                start >= this.nextNodAt &&
                nowMs < start + config.nodDurationSeconds * 1000
            ) {
                this.nodStart = start;
                this.nextNodAt = start + config.nodCooldownMs;
            }
        }
        const phase = (nowMs - (this.nodStart ?? Infinity)) / (1000 * config.nodDurationSeconds);
        const nod = evaluateNodEnvelope(phase);
        return { listening: this.lean, nod, yaw: this.yaw };
    }
}

/**
 * うなずきの正規化進行度（`0..1`）から非対称な強度を返す。
 *
 * 開始直後に負の予備動作（わずかな上向き）を挟み、素早く正の頂点 `1.0` に到達したあと、
 * 余韻を持たせて緩やかに `0` へ戻す。区間外は `0`。
 */
export function evaluateNodEnvelope(phase: number): number {
    if (phase <= 0 || phase >= 1 || !Number.isFinite(phase)) {
        return 0;
    }
    const config = CHARACTER_IDLE_MOTION_CONFIG.listening;
    const anticipationEnd = config.nodAnticipationEndPhase;
    const peakPhase = config.nodPeakPhase;

    if (phase < anticipationEnd) {
        const u = phase / anticipationEnd;
        return -config.nodAnticipationDepth * Math.sin(Math.PI * u);
    }
    if (phase < peakPhase) {
        const u = (phase - anticipationEnd) / (peakPhase - anticipationEnd);
        return Math.sin((Math.PI / 2) * u) ** 2;
    }
    const u = (phase - peakPhase) / (1 - peakPhase);
    return (0.5 * (1 + Math.cos(Math.PI * u))) ** 1.5;
}
