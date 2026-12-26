import { expect, it, vi } from "vitest";
import { formatJitterBufferDelayMs } from "../rtcJitterBufferDelay";
import { normalizeRtcStatsRecord } from "../rtcStatsRecords";
import { RtcStatsReporter } from "../rtcStatsReporter";

type InboundFixture = RTCStats & {
    kind: string;
    jitterBufferDelay?: number | null;
    jitterBufferEmittedCount?: number | null;
};

function inbound(
    delay?: number | null,
    emittedCount?: number | null,
    id = "audio-in",
): InboundFixture {
    return {
        id,
        timestamp: 1,
        type: "inbound-rtp",
        kind: "audio",
        jitterBufferDelay: delay,
        jitterBufferEmittedCount: emittedCount,
    };
}

function fixture() {
    const metrics = new Map<string, string>();
    const reporter = new RtcStatsReporter({
        addRtcEventLog: vi.fn(),
        pushTrendPoint: vi.fn(),
        updateMetricValue: (key, value) => metrics.set(key, value),
    });
    const collect = async (row?: ReturnType<typeof inbound>) => {
        const report = new Map<string, RTCStats>();
        if (row) report.set(row.id, row);
        await reporter.collectAndRender({ getStats: async () => report });
        return metrics.get("inboundJitterBufferDelay");
    };
    return { reporter, collect, metrics };
}

it("初回は基準を保存し、以降は区間平均を小数1桁のmsで表示する", async () => {
    const { collect } = fixture();
    expect(await collect(inbound(10, 100))).toBe("-");
    expect(await collect(inbound(10.1234, 110))).toBe("12.3 ms");
    expect(await collect(inbound(10.6234, 130))).toBe("25.0 ms");
    expect(await collect(inbound(10.6234, 140))).toBe("0.0 ms");
});

it("出力サンプル数が増加しない区間は欠損表示にして基準を更新する", async () => {
    const { collect } = fixture();
    expect(await collect(inbound(10, 100))).toBe("-");
    expect(await collect(inbound(11, 100))).toBe("-");
    expect(await collect(inbound(11.2, 110))).toBe("20.0 ms");
});

it.each([
    [10, 50],
    [1, 110],
    [1, 50],
])("カウンター減少（%s秒、%sサンプル）から復帰する", async (delay, count) => {
    const { collect } = fixture();
    await collect(inbound(10, 100));
    expect(await collect(inbound(delay, count))).toBe("-");
    expect(await collect(inbound(delay + 0.5, count + 10))).toBe("50.0 ms");
});

it.each([
    [undefined, undefined],
    [undefined, 110],
    [11, undefined],
    [null, null],
    [null, 110],
    [11, null],
    [NaN, 110],
    [11, NaN],
    [Infinity, 110],
    [11, Infinity],
    [-Infinity, 110],
    [11, -Infinity],
    [-1, 110],
    [11, -1],
])("不正・欠損値（%s秒、%sサンプル）では最後の有効値を維持する", async (delay, count) => {
    const { collect } = fixture();
    expect(await collect(inbound(delay, count))).toBe("-");
    expect(await collect(inbound(10, 100))).toBe("-");
    expect(await collect(inbound(delay, count))).toBe("-");
    expect(await collect(inbound(10.5, 120))).toBe("25.0 ms");
});

it("ブラウザー境界のnullをundefinedに正規化する", () => {
    const normalized = normalizeRtcStatsRecord(inbound(null, null));
    expect(normalized.jitterBufferDelay).toBeUndefined();
    expect(normalized.jitterBufferEmittedCount).toBeUndefined();
});

it("ストリームが欠損した後は基準を取り直す", async () => {
    const { collect } = fixture();
    await collect(inbound(10, 100));
    expect(await collect()).toBe("-");
    expect(await collect(inbound(11, 110))).toBe("-");
    expect(await collect(inbound(11.5, 120))).toBe("50.0 ms");
});

it("ストリームIDが変わると基準を取り直す", async () => {
    const { collect } = fixture();
    await collect(inbound(10, 100));
    expect(await collect(inbound(11, 110, "new-audio"))).toBe("-");
    expect(await collect(inbound(11.5, 120, "new-audio"))).toBe("50.0 ms");
});

it("統計未対応の別ストリームへの切替でも旧基準を破棄する", async () => {
    const { collect } = fixture();
    await collect(inbound(10, 100));
    expect(await collect(inbound(undefined, undefined, "new-audio"))).toBe("-");
    expect(await collect(inbound(11, 110))).toBe("-");
});

it("reset後は同じストリームIDでも初回扱いにする", async () => {
    const { reporter, collect } = fixture();
    await collect(inbound(10, 100));
    expect(await collect(inbound(11, 110))).toBe("100.0 ms");
    reporter.reset();
    expect(await collect(inbound(12, 120))).toBe("-");
    expect(await collect(inbound(12.5, 130))).toBe("50.0 ms");
});

it("resetをまたいで完了した旧接続の収集結果は破棄する", async () => {
    const { reporter, collect, metrics } = fixture();
    await collect(inbound(10, 100));
    const oldReport = new Map([["audio-in", inbound(11, 110)]]);
    const pending = reporter.collectAndRender({ getStats: async () => oldReport });
    reporter.reset();
    await pending;
    expect(metrics.get("inboundJitterBufferDelay")).toBe("-");
    expect(await collect(inbound(12, 120))).toBe("-");
    expect(await collect(inbound(12.5, 130))).toBe("50.0 ms");
});

it("差分計算が有限値を超えた場合も欠損表示にする", async () => {
    const { collect } = fixture();
    await collect(inbound(0, 0));
    expect(await collect(inbound(Number.MAX_VALUE, 1))).toBe("-");
});

it.each([undefined, NaN, Infinity, -Infinity, -1])("不正な表示値 %s は欠損扱いにする", (value) => {
    expect(formatJitterBufferDelayMs(value)).toBe("-");
});
