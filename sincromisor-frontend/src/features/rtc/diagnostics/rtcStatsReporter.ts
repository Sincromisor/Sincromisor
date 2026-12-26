import type { DebugConsoleManager } from "../../debug/model/debugConsoleManager";
import {
    calcJitterBufferDelay,
    formatJitterBufferDelayMs,
    type RtcJitterBufferCounter,
} from "./rtcJitterBufferDelay";
import {
    normalizeRtcStatsRecord,
    type RtcStatsRecord,
    selectedAudioCandidatePair,
} from "./rtcStatsRecords";

type RtcByteCounter = { bytes: number; timestamp: number };

type RtcBitrateResult = {
    bitrate: number | undefined;
    next: RtcByteCounter | undefined;
};

/**
 * RTCStatsReportをデバッグUIの表示値と推移グラフへ変換する。
 * 接続単位で前回値を保持し、区間統計の差分計算へ渡す。
 */
export class RtcStatsReporter {
    private previousOutboundAudio: RtcByteCounter | undefined;
    private previousInboundAudio: RtcByteCounter | undefined;
    private previousInboundJitterBuffer: RtcJitterBufferCounter | undefined;
    private collectionGeneration = 0;
    private currentRouteSignature?: string;

    constructor(
        private readonly logger: Pick<
            DebugConsoleManager,
            "addRtcEventLog" | "pushTrendPoint" | "updateMetricValue"
        >,
    ) {}

    /** 接続終了時に計測基準を破棄し、処理中の旧接続の統計も無効化する。 */
    reset(): void {
        this.collectionGeneration += 1;
        this.previousInboundJitterBuffer = undefined;
        this.previousOutboundAudio = undefined;
        this.previousInboundAudio = undefined;
        this.currentRouteSignature = undefined;
    }

    /** 受信・送信統計を取得し、現在の接続の診断表示を更新する。 */
    async collectAndRender(peerConnection: Pick<RTCPeerConnection, "getStats">): Promise<void> {
        const generation = this.collectionGeneration;
        const report = await peerConnection.getStats();
        if (generation !== this.collectionGeneration) return;
        const summary = collectRtcStatsSummary(report);
        const outboundResult = calcBitrate(
            summary.outboundAudio?.bytesSent,
            summary.outboundAudio?.timestamp,
            this.previousOutboundAudio,
        );
        this.previousOutboundAudio = outboundResult.next;
        this.renderOutboundAudio(summary.outboundAudio, outboundResult.bitrate);

        const inboundResult = calcBitrate(
            summary.inboundAudio?.bytesReceived,
            summary.inboundAudio?.timestamp,
            this.previousInboundAudio,
        );
        this.previousInboundAudio = inboundResult.next;
        this.renderInboundAudio(summary.inboundAudio, inboundResult.bitrate);
        this.renderCandidateRoute(summary);
    }

    private renderOutboundAudio(
        outboundAudio: RtcStatsRecord | undefined,
        bitrate: number | undefined,
    ): void {
        this.logger.updateMetricValue("outboundAudioBitrate", formatBitrate(bitrate));
        this.logger.pushTrendPoint("trendOutboundAudioBitrate", bitrate);
        this.logger.updateMetricValue(
            "outboundPacketsSent",
            outboundAudio?.packetsSent === undefined ? "-" : `${outboundAudio.packetsSent}`,
        );
    }

    private renderInboundAudio(
        inboundAudio: RtcStatsRecord | undefined,
        bitrate: number | undefined,
    ): void {
        this.logger.updateMetricValue("inboundAudioBitrate", formatBitrate(bitrate));
        this.logger.pushTrendPoint("trendInboundAudioBitrate", bitrate);
        this.renderInboundPacketLoss(inboundAudio);
        const jitterBuffer = calcJitterBufferDelay(inboundAudio, this.previousInboundJitterBuffer);
        this.previousInboundJitterBuffer = jitterBuffer.next;
        this.logger.updateMetricValue(
            "inboundJitterBufferDelay",
            formatJitterBufferDelayMs(jitterBuffer.delayMs),
        );

        if (inboundAudio?.jitter === undefined) {
            this.logger.updateMetricValue("inboundJitter", "-");
            return;
        }
        this.logger.updateMetricValue(
            "inboundJitter",
            `${(inboundAudio.jitter * 1000).toFixed(1)} ms`,
        );
    }

    private renderInboundPacketLoss(inboundAudio: RtcStatsRecord | undefined): void {
        const packetsLost = inboundAudio?.packetsLost;
        const packetsReceived = inboundAudio?.packetsReceived;
        this.logger.updateMetricValue(
            "inboundPacketsLost",
            packetsLost === undefined ? "-" : `${packetsLost}`,
        );
        if (
            packetsLost === undefined ||
            packetsReceived === undefined ||
            packetsLost + packetsReceived <= 0
        ) {
            this.logger.updateMetricValue("inboundPacketLossRate", "-");
            this.logger.pushTrendPoint("trendInboundPacketLossRate", undefined);
            return;
        }

        const lossRate = (packetsLost / (packetsLost + packetsReceived)) * 100;
        this.logger.updateMetricValue("inboundPacketLossRate", `${lossRate.toFixed(2)}%`);
        this.logger.pushTrendPoint("trendInboundPacketLossRate", lossRate);
    }

    /** 標準参照で選んだ経路だけを表示し、欠損は項目ごとに消去する。 */
    private renderCandidateRoute(summary: RtcStatsSummary): void {
        this.renderRoundTripTime(summary.selectedPair);
        this.logger.updateMetricValue(
            "rtcAvailableOutgoingBitrate",
            formatBitrate(summary.selectedPair?.availableOutgoingBitrate),
        );

        const localCandidate = summary.selectedPair?.localCandidateId
            ? summary.localCandidates.get(summary.selectedPair.localCandidateId)
            : undefined;
        const remoteCandidate = summary.selectedPair?.remoteCandidateId
            ? summary.remoteCandidates.get(summary.selectedPair.remoteCandidateId)
            : undefined;
        // 片側の候補欠落で、取得済みのRTT・反対側候補まで消さない。
        const localType = localCandidate?.candidateType ?? "-";
        const remoteType = remoteCandidate?.candidateType ?? "-";
        const localProtocol = localCandidate?.protocol ?? "-";
        const relayProtocol = localCandidate?.relayProtocol
            ? `/${localCandidate.relayProtocol}`
            : "";
        const localEndpoint = candidateEndpointLabel(localCandidate);
        const remoteEndpoint = candidateEndpointLabel(remoteCandidate);

        this.logger.updateMetricValue(
            "rtcCandidatePair",
            localCandidate || remoteCandidate ? `${localType} -> ${remoteType}` : "-",
        );
        this.logger.updateMetricValue("rtcTransportProtocol", `${localProtocol}${relayProtocol}`);
        this.logger.updateMetricValue("rtcLocalCandidate", localEndpoint);
        this.logger.updateMetricValue("rtcRemoteCandidate", remoteEndpoint);
        if (!localCandidate || !remoteCandidate) {
            this.currentRouteSignature = undefined;
            return;
        }

        const routeSignature = `${localEndpoint}=>${remoteEndpoint}`;
        if (this.currentRouteSignature !== routeSignature) {
            this.currentRouteSignature = routeSignature;
            this.logger.addRtcEventLog(`selected route: ${localEndpoint} -> ${remoteEndpoint}`);
        }
    }

    private renderRoundTripTime(selectedPair: RtcStatsRecord | undefined): void {
        if (selectedPair?.currentRoundTripTime === undefined) {
            this.logger.updateMetricValue("rtcRoundTripTime", "-");
            this.logger.pushTrendPoint("trendRoundTripTime", undefined);
            return;
        }

        this.logger.updateMetricValue(
            "rtcRoundTripTime",
            `${(selectedPair.currentRoundTripTime * 1000).toFixed(1)} ms`,
        );
        this.logger.pushTrendPoint("trendRoundTripTime", selectedPair.currentRoundTripTime * 1000);
    }
}

type RtcStatsSummary = {
    outboundAudio: RtcStatsRecord | undefined;
    inboundAudio: RtcStatsRecord | undefined;
    selectedPair: RtcStatsRecord | undefined;
    localCandidates: Map<string, RtcStatsRecord>;
    remoteCandidates: Map<string, RtcStatsRecord>;
};

/** 音声カウンターと候補参照を集め、使用経路は共通の標準参照処理へ委ねる。 */
function collectRtcStatsSummary(report: RTCStatsReport): RtcStatsSummary {
    const outboundAudioStats: RtcStatsRecord[] = [];
    const inboundAudioStats: RtcStatsRecord[] = [];
    const localCandidates = new Map<string, RtcStatsRecord>();
    const remoteCandidates = new Map<string, RtcStatsRecord>();

    report.forEach((stats) => {
        const statsRecord = normalizeRtcStatsRecord(stats);
        if (
            statsRecord.type === "outbound-rtp" &&
            statsRecord.kind === "audio" &&
            !statsRecord.isRemote
        ) {
            outboundAudioStats.push(statsRecord);
        }
        if (
            statsRecord.type === "inbound-rtp" &&
            statsRecord.kind === "audio" &&
            !statsRecord.isRemote
        ) {
            inboundAudioStats.push(statsRecord);
        }
        if (statsRecord.type === "local-candidate") {
            localCandidates.set(statsRecord.id, statsRecord);
        }
        if (statsRecord.type === "remote-candidate") {
            remoteCandidates.set(statsRecord.id, statsRecord);
        }
    });

    return {
        outboundAudio: outboundAudioStats[0],
        inboundAudio: inboundAudioStats[0],
        selectedPair: selectedAudioCandidatePair(report),
        localCandidates,
        remoteCandidates,
    };
}

function formatBitrate(bitsPerSecond: number | undefined): string {
    if (bitsPerSecond === undefined || !Number.isFinite(bitsPerSecond) || bitsPerSecond < 0) {
        return "-";
    }
    if (bitsPerSecond >= 1_000_000) {
        return `${(bitsPerSecond / 1_000_000).toFixed(2)} Mbps`;
    }
    if (bitsPerSecond >= 1_000) {
        return `${(bitsPerSecond / 1_000).toFixed(1)} kbps`;
    }
    return `${bitsPerSecond.toFixed(0)} bps`;
}

function calcBitrate(
    currentBytes: number | undefined,
    currentTimestamp: number | undefined,
    prev: RtcByteCounter | undefined,
): RtcBitrateResult {
    if (currentBytes === undefined || currentTimestamp === undefined) {
        return { bitrate: undefined, next: prev };
    }
    if (prev === undefined) {
        return {
            bitrate: undefined,
            next: { bytes: currentBytes, timestamp: currentTimestamp },
        };
    }
    const durationSec = (currentTimestamp - prev.timestamp) / 1000;
    if (durationSec <= 0) {
        return { bitrate: undefined, next: prev };
    }
    const bitrate = ((currentBytes - prev.bytes) * 8) / durationSec;
    return {
        bitrate,
        next: { bytes: currentBytes, timestamp: currentTimestamp },
    };
}

/** 候補参照の取得済み項目を端末表示へ整形する。中央診断には渡さない。 */
function candidateEndpointLabel(candidate: RtcStatsRecord | undefined): string {
    if (!candidate) {
        return "-";
    }
    const address = candidate.address ?? candidate.ip ?? "-";
    const port = candidate.port === undefined ? "-" : `${candidate.port}`;
    const type = candidate.candidateType ?? "-";
    const protocol = candidate.protocol ?? "-";
    return `${address}:${port} (${type}/${protocol})`;
}
