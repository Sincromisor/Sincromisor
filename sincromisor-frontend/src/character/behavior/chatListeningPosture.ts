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
        const nod = phase > 0 && phase < 1 ? Math.sin(Math.PI * phase) ** 2 : 0;
        return { listening: this.lean, nod, yaw: this.yaw };
    }
}
