import type { SincroAppEvent, SincroAppLifecycleState } from "../controller/sincroAppTypes";
import {
    audioInputFailureMessage,
    type SincroAudioInputState,
} from "../controller/sincroAudioInputState";
import type { SincroRtcStartState } from "../controller/sincroRtcSessionController";

type ConnectionStateParams = {
    lifecycleState: SincroAppLifecycleState;
    connectionState?: RTCPeerConnectionState;
    iceConnectionState: string;
    signalingState: string;
    audioInputState?: SincroAudioInputState;
    rtcStartState?: SincroRtcStartState;
};

/** 停止中・停止済みの操作状態を優先し、残った診断値で接続中へ戻さずUI向け接続状態へ変換する。 */
export function buildSincroAppConnectionStateEvent(params: ConnectionStateParams): SincroAppEvent {
    if (params.lifecycleState === "stopping") {
        return { type: "connection_state", value: "stopping" };
    }
    if (params.lifecycleState === "stopped") {
        return { type: "connection_state", value: "stopped" };
    }
    // 音声取得が未完了・失敗ならRTC接続中とは表示せず、体験全体の停止とも区別する。
    if (params.audioInputState?.status === "failed") {
        return {
            type: "connection_state",
            value: "input_failed",
            detail: audioInputFailureMessage(params.audioInputState.reason),
        };
    }
    if (params.audioInputState?.status === "acquiring") {
        return { type: "connection_state", value: "starting", detail: "マイクを準備中" };
    }
    // RTCクライアント生成前の準備・失敗を、旧PeerConnectionの接続状態より優先する。
    if (params.rtcStartState?.status === "failed") {
        return {
            type: "connection_state",
            value: "rtc_start_failed",
            detail: params.rtcStartState.reason,
        };
    }
    if (params.rtcStartState?.status === "loading") {
        return { type: "connection_state", value: "connecting", detail: "接続設定を取得中" };
    }
    return buildTransportConnectionStateEvent(params);
}

/** 通信状態を優先して表示し、診断値で接続状態を判定できなければ体験の状態を使う。 */
function buildTransportConnectionStateEvent(params: ConnectionStateParams): SincroAppEvent {
    const ice = params.iceConnectionState.toLowerCase();
    const signaling = params.signalingState.toLowerCase();

    // ICE成功だけでは暗号通信の準備完了とは限らない。全体の失敗を優先する。
    const connection = params.connectionState;
    if (connection === "failed" || connection === "disconnected" || connection === "closed") {
        return { type: "connection_state", value: "degraded", detail: `rtc:${connection}` };
    }
    if (connection === "connected") {
        return { type: "connection_state", value: "connected", detail: "rtc:connected" };
    }
    if (ice === "checking") {
        return { type: "connection_state", value: "connecting", detail: "ice:checking" };
    }
    if (ice === "failed" || ice === "disconnected") {
        return { type: "connection_state", value: "degraded", detail: `ice:${ice}` };
    }
    if (params.lifecycleState === "starting") {
        return { type: "connection_state", value: "starting" };
    }
    if (params.lifecycleState === "running") {
        return {
            type: "connection_state",
            value: "connecting",
            detail: signaling ? `signaling:${signaling}` : "running",
        };
    }
    return { type: "connection_state", value: "idle" };
}
