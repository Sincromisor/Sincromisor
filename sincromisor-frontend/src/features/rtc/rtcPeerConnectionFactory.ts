import { frontendLogger } from "../../shared/logging/appLogger";
import { createRtcDataChannels, type RtcDataChannels } from "./rtcDataChannels";
import type { ChatMessage, SpeechCancelledMessage, TelopChannelMessage } from "./rtcMessage";
import { setupRtcPeerConnectionEvents } from "./rtcPeerConnectionEvents";
import { setupRtcRemoteTrackHandlers } from "./rtcRemoteTrackHandlers";
import type { SincroRTCConfig } from "./sincroRtcConfigManager";

type RtcPeerConnectionFactoryParams = {
    audioTrack: MediaStreamTrack;
    onRemoteAudioTrack?: Parameters<typeof setupRtcRemoteTrackHandlers>[0]["onRemoteAudioTrack"];
    logger: Parameters<typeof setupRtcPeerConnectionEvents>[0]["logger"] &
        Parameters<typeof setupRtcRemoteTrackHandlers>[0]["logger"] &
        Parameters<typeof createRtcDataChannels>[0]["logger"];
    onConnectionStateChange: (state: RTCPeerConnectionState) => void;
    onIceConnectionStateChange: (state: RTCIceConnectionState) => void;
    onTelopMessage: (msg: TelopChannelMessage) => void;
    onTranslateEvent?: Parameters<typeof createRtcDataChannels>[0]["onTranslateEvent"];
    onTextMessage: (msg: ChatMessage) => void;
    onSpeechCancelled?: (msg: SpeechCancelledMessage) => void;
    sendIceCandidate: (candidate: RTCIceCandidateInit | null) => void;
    sincroConfig: SincroRTCConfig;
    signal: AbortSignal;
};

/** PeerConnectionと、このconnectionが所有する2つのDataChannelをまとめたresource bundle。 */
export type RtcPeerConnectionBundle = RtcDataChannels & {
    peerConnection: RTCPeerConnection;
};

/**
 * 音声トラックから1接続世代分のPeerConnectionとDataChannelを生成する。
 * 呼び出し元は世代の中断で全イベント購読を解除し、接続の終了と音声トラックの停止可否を管理する。
 */
export function createRtcPeerConnectionBundle(
    params: RtcPeerConnectionFactoryParams,
): RtcPeerConnectionBundle {
    const config = createRtcConfiguration(params.sincroConfig);
    frontendLogger.debug("RTC peer connection config prepared.", {
        iceServerCount: config.iceServers?.length ?? 0,
    });

    const peerConnection = new RTCPeerConnection(config);
    // 登録途中で失敗した接続にも後着イベントがあり得る。購読を外してから
    // PeerConnectionとそのチャネルを閉じ、再試行で使うマイクは取得側に残す。
    const setup = new AbortController();
    const signal = AbortSignal.any([params.signal, setup.signal]);
    try {
        const events = { ...params, peerConnection, signal };
        setupRtcPeerConnectionEvents(events);
        setupRtcRemoteTrackHandlers(events);
        const channels = createRtcDataChannels(events);
        peerConnection.addTrack(params.audioTrack);
        return { peerConnection, ...channels };
    } catch (error) {
        setup.abort();
        peerConnection.close();
        throw error;
    }
}

function createRtcConfiguration(sincroConfig: SincroRTCConfig): RTCConfiguration {
    return {
        iceServers: sincroConfig.iceServers,
    };
}
