/**
 * 1 接続世代内の ICE 候補バッファ上限監視と FIFO HTTP 送信列を管理する。
 * Answer 受信前に蓄積した候補と受信後に到着した候補を同一 Promise chain へ載せ、
 * revision 単位の送信順序を保ちつつ世代切替時に安全にリセットする。
 */
import type { DebugConsoleManager } from "../debug/model/debugConsoleManager";
import { sendRtcIceCandidate } from "./rtcIceCandidateSender";
import type { RtcNegotiationStateMachine, RtcOfferIdentity } from "./rtcNegotiationStateMachine";
import type { SincroRTCConfig } from "./sincroRtcConfigManager";

/** 1 接続世代で Answer 待ちと HTTP 送信待ちを合算して保持できる ICE 候補数の上限。 */
export const MAX_PENDING_ICE_CANDIDATES = 64;

/** `RtcIceCandidateFlight` が接続世代の現在状態へアクセスするための最小境界。 */
export type RtcIceCandidateFlightHost = {
    logger: DebugConsoleManager;
    getNegotiationState: () => RtcNegotiationStateMachine;
    getPendingIdentity: () => RtcOfferIdentity | undefined;
    getCurrentGeneration: () => number;
    isCurrentGeneration: (generation: number) => boolean;
    getAbortSignal: () => AbortSignal;
    getSincroConfig: () => SincroRTCConfig;
    onFailure: (error: unknown, identity?: RtcOfferIdentity) => Promise<void>;
};

/** 接続世代ごとの ICE 候補保持数上限と FIFO 送信 Promise 列を所有する。 */
export class RtcIceCandidateFlight {
    private sendChain: Promise<void> = Promise.resolve();
    private pendingCount = 0;

    constructor(private readonly host: RtcIceCandidateFlightHost) {}

    /** 新しい接続世代へ移る際、旧世代の失敗済み送信列と保持数を初期化する。 */
    reset(): void {
        this.sendChain = Promise.resolve();
        this.pendingCount = 0;
    }

    /** 待機中候補カウントだけを初期化する（停止・終端失敗時）。 */
    clearPendingCount(): void {
        this.pendingCount = 0;
    }

    /** 現在進行中および待機中に追記された候補送信がすべて終わるまで待つ。 */
    async drainInFlight(): Promise<void> {
        let current: Promise<void>;
        do {
            current = this.sendChain;
            await current;
        } while (current !== this.sendChain);
    }

    /** Answer 前に蓄積した候補を FIFO 送信列へ載せ、完了まで待機する。 */
    async flushRevision(revision: number): Promise<void> {
        const state = this.host.getNegotiationState();
        const identity = state.identity;
        if (identity?.sessionId === undefined) {
            throw new Error("RTC candidate flush requires an assigned session.");
        }
        const sessionId = identity.sessionId;
        const generation = this.host.getCurrentGeneration();
        const queuedCandidates = state.drainCandidates(revision);
        // Answer 前 queue と Answer 後 candidate を同じ Promise chain へ載せ、revision 内の FIFO を維持する。
        this.sendChain = this.sendChain.then(async () => {
            for (const queued of queuedCandidates) {
                await this.sendCandidate(queued.candidate, sessionId, revision, generation);
            }
        });
        await this.sendChain;
    }

    /** 現世代の ICE 候補を受け取り、Answer 前は蓄積、確定後は FIFO 送信列へ追記する。 */
    handleCandidate(generation: number, candidate: RTCIceCandidateInit | null): void {
        if (!this.host.isCurrentGeneration(generation)) {
            return;
        }
        if (this.pendingCount >= MAX_PENDING_ICE_CANDIDATES) {
            void this.host.onFailure(
                new Error("RTC candidate queue overflow."),
                this.host.getPendingIdentity(),
            );
            return;
        }
        this.pendingCount += 1;
        const normalized =
            candidate !== null && (candidate.candidate ?? "").trim() === "" ? null : candidate;
        const state = this.host.getNegotiationState();
        const pendingIdentity = this.host.getPendingIdentity();
        const revision = pendingIdentity?.revision ?? state.identity?.revision;
        const sessionId = state.identity?.sessionId;
        if (revision === undefined || sessionId === undefined || pendingIdentity !== undefined) {
            try {
                state.enqueueCandidate(normalized, revision ?? 1);
            } catch (error) {
                void this.host.onFailure(error, pendingIdentity);
            }
            return;
        }
        this.sendChain = this.sendChain
            .then(() => this.sendCandidate(normalized, sessionId, revision, generation))
            .catch((error) => {
                // 中断された旧世代の HTTP 失敗で、新接続や停止後の表示を変更しない。
                if (this.host.isCurrentGeneration(generation)) {
                    return this.host.onFailure(error);
                }
                return undefined;
            });
    }

    private async sendCandidate(
        candidate: RTCIceCandidateInit | null,
        sessionId: string,
        revision: number,
        generation: number,
    ): Promise<void> {
        if (!this.host.isCurrentGeneration(generation)) {
            return;
        }
        try {
            await sendRtcIceCandidate({
                candidate,
                logger: this.host.logger,
                offerRevision: revision,
                sessionId,
                signal: this.host.getAbortSignal(),
                sincroConfig: this.host.getSincroConfig(),
            });
        } finally {
            if (this.host.isCurrentGeneration(generation)) this.pendingCount -= 1;
        }
    }
}
