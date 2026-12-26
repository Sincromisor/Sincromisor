import type { RtcStatsRecord } from "./rtcStatsRecords";

/** 受信音声ストリームごとの累積滞留時間（秒）とバッファから出たサンプル数。 */
export type RtcJitterBufferCounter = { id: string; delay: number; emittedCount: number };

type RtcJitterBufferResult = {
    delayMs: number | undefined;
    next: RtcJitterBufferCounter | undefined;
};

/**
 * WebRTC Statsの累積カウンターから計測区間の平均滞留時間（ms）を求める。
 * 同一ストリームの有効な前回値を基準にし、未取得やリセット時は表示値を欠損とする。
 */
export function calcJitterBufferDelay(
    inboundAudio: RtcStatsRecord | undefined,
    prev: RtcJitterBufferCounter | undefined,
): RtcJitterBufferResult {
    if (inboundAudio === undefined) {
        return { delayMs: undefined, next: undefined };
    }
    const delay = inboundAudio.jitterBufferDelay;
    const emittedCount = inboundAudio.jitterBufferEmittedCount;
    if (!isValidCounter(delay) || !isValidCounter(emittedCount)) {
        // 同一ストリームの一時的な欠損では最後の有効値を維持する。
        return { delayMs: undefined, next: prev?.id === inboundAudio.id ? prev : undefined };
    }
    const next = { id: inboundAudio.id, delay, emittedCount };
    if (prev === undefined || prev.id !== next.id) {
        return { delayMs: undefined, next };
    }
    const deltaDelay = delay - prev.delay;
    const deltaEmittedCount = emittedCount - prev.emittedCount;
    // 増加なしや巻き戻りでも基準を更新し、次の区間から計測を再開する。
    if (deltaEmittedCount <= 0 || deltaDelay < 0) {
        return { delayMs: undefined, next };
    }
    const delayMs = (deltaDelay / deltaEmittedCount) * 1000;
    return { delayMs: isValidCounter(delayMs) ? delayMs : undefined, next };
}

function isValidCounter(value: number | undefined): value is number {
    return value !== undefined && Number.isFinite(value) && value >= 0;
}

/** 平均滞留時間を小数1桁のms表示に整形し、欠損や不正値は「-」にする。 */
export function formatJitterBufferDelayMs(delayMs: number | undefined): string {
    return isValidCounter(delayMs) ? `${delayMs.toFixed(1)} ms` : "-";
}
