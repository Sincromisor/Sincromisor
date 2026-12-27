import { frontendLogger } from "../../shared/logging/appLogger";
import { diagnosticReason } from "../../shared/logging/browserDiagnostics";
import { ChatMessageService } from "../conversation/chat/model/chatMessageService";
import { TalkManager } from "../conversation/talk/talkManager";
import { DebugConsoleManager } from "../debug/model/debugConsoleManager";
import type { TranslateEvent, TranslateOfferSettings } from "../translate/translateTypes";
import { replaceRtcAudioTrack, setRtcAudioMute } from "./rtcAudioTrackSender";
import { RtcBundleDiagnostics } from "./rtcBundleDiagnostics";
import { handleRtcConnectionState, handleRtcIceConnectionState } from "./rtcConnectionStateHandler";
import { RtcDisconnectedGraceTimer } from "./rtcDisconnectedGraceTimer";
import { RtcIceCandidateFlight } from "./rtcIceCandidateFlight";
import type { ChatMessage, SpeechCancelledMessage, TelopChannelMessage } from "./rtcMessage";
import { negotiateRtcSession } from "./rtcNegotiation";
import { RtcNegotiationStateMachine, type RtcOfferIdentity } from "./rtcNegotiationStateMachine";
import {
    createRtcPeerConnectionBundle,
    type RtcPeerConnectionBundle,
} from "./rtcPeerConnectionFactory";
import { closeRtcPeerConnection } from "./rtcPeerConnectionShutdown";
import { resolveRtcReplacementConfig } from "./rtcReplacementConfig";
import { RtcSignalingHttpError } from "./rtcSignalingHttp";
import { buildRtcStartSystemMessage, buildRtcTerminalFailureMessage } from "./rtcTalkModeMessages";
import {
    rtcConfigManager,
    type SincroRTCConfig,
    type SincroRTCConfigManager,
} from "./sincroRtcConfigManager";

/** `RTCTalkClient` 構築時に渡す初期接続設定・音声トラック・任意の依存差し替え。 */
export type RTCTalkClientOptions = {
    sincroConfig: SincroRTCConfig;
    audioTrack: MediaStreamTrack;
    talkMode: string;
    configManager?: Pick<SincroRTCConfigManager, "getConfig">;
    onRemoteAudioTrack?: Parameters<typeof createRtcPeerConnectionBundle>[0]["onRemoteAudioTrack"];
    onRemoteAudioEnd?: () => void;
    translateSettings?: TranslateOfferSettings;
};

// reason: structure-threshold-exception bundle generationとnegotiation stateの原子的境界を単一所有者へ保つため（ICE候補送信と文言生成は分離済み）。
/**
 * 1つの論理RTC接続についてPeerConnection bundleとsignaling stateを所有する。
 *
 * 会話・診断のPion sessionでは同一bundle上のICE restartをsingle-flightで行う。session消失または
 * legacy切断だけは旧bundleをcloseして新bundleのinitial Offerへ移る。terminal failure後の
 * 自動再接続は行わない。翻訳の異常終了も上位AppControllerの明示的な新規開始を待つ。
 */
export class RTCTalkClient {
    private audioTrack: MediaStreamTrack;
    private bundle: RtcPeerConnectionBundle;
    private bundleGeneration = 0;
    private readonly candidateFlight: RtcIceCandidateFlight;
    private readonly chatMessageService = ChatMessageService.getService();
    private readonly configManager: Pick<SincroRTCConfigManager, "getConfig">;
    private readonly diagnostics: RtcBundleDiagnostics;
    private readonly disconnectedGrace: RtcDisconnectedGraceTimer;
    private generationAbortController = new AbortController();
    private isMuted = false;
    private readonly logger = DebugConsoleManager.getManager();
    private negotiationFlight?: Promise<void>;
    // 更新開始前の旧候補待機中も、重複した失敗通知を同じ更新処理へ合流させる。
    private restarting = false;
    private negotiationState = new RtcNegotiationStateMachine();
    private readonly onRemoteAudioEnd?: () => void;
    private readonly onRemoteAudioTrack?: RTCTalkClientOptions["onRemoteAudioTrack"];
    private pendingIdentity?: RtcOfferIdentity;
    private sincroConfig: SincroRTCConfig;
    private readonly talkMode: string;
    private readonly translateSettings?: TranslateOfferSettings;

    /** 翻訳イベントの追加購読窓口。 */
    translateEventCallback: (event: TranslateEvent) => void = () => {};
    /** telop_ch受信を上位conversation/character層へ通知する差し替え可能callback。 */
    telopChannelCallback: (msg: TelopChannelMessage) => void = () => {};
    /** text_ch受信を上位conversation層へ通知する差し替え可能callback。 */
    textChannelCallback: (msg: ChatMessage) => void = () => {};
    /** text_chの発話取消通知を上位conversation層へ渡す差し替え可能callback。 */
    speechCancelledCallback: (msg: SpeechCancelledMessage) => void = () => {};
    /** 新しい接続世代の受信開始前に、上位の発話順序などセッション固有状態を破棄する。 */
    sessionResetCallback: () => void = () => {};
    /** 置換を開始できないときは最新の送信トラックを開始制御に返し、利用者の再試行を待つ。 */
    replacementFailedCallback: (reason: string, track: MediaStreamTrack) => void = () => {};
    /** 接続復帰時は引数なし、terminal/degraded時は表示message付きでhealth UIへ通知する。 */
    rtcHealthCallback: (message?: string) => void = () => {};

    /** 初期 audio track と signaling 設定から bundle を作る。network I/O は start まで行わない。 */
    constructor(options: RTCTalkClientOptions) {
        this.audioTrack = options.audioTrack;
        this.sincroConfig = options.sincroConfig;
        this.talkMode = options.talkMode;
        this.configManager = options.configManager ?? rtcConfigManager;
        this.onRemoteAudioTrack = options.onRemoteAudioTrack;
        this.onRemoteAudioEnd = options.onRemoteAudioEnd;
        this.translateSettings = options.translateSettings;
        this.candidateFlight = new RtcIceCandidateFlight({
            logger: this.logger,
            getNegotiationState: () => this.negotiationState,
            getPendingIdentity: () => this.pendingIdentity,
            getCurrentGeneration: () => this.bundleGeneration,
            isCurrentGeneration: (generation) => this.isCurrentGeneration(generation),
            getAbortSignal: () => this.generationAbortController.signal,
            getSincroConfig: () => this.sincroConfig,
            onFailure: (error, identity) => this.handleGenerationFailure(error, identity),
        });
        this.bundle = this.createBundle();
        this.diagnostics = new RtcBundleDiagnostics({
            getPeerConnection: () => this.bundle.peerConnection,
            getSessionId: () => this.negotiationState.identity?.sessionId,
            logger: this.logger,
        });
        this.disconnectedGrace = new RtcDisconnectedGraceTimer({
            onGraceExpired: () => void this.recoverFromIceFailure(true),
        });
    }

    /** 話し終えを通知する。送信できない状態では明示的に失敗する。 */
    sendTranslateFinish(): void {
        if (this.talkMode !== "translate" || this.bundle.textChannel.readyState !== "open") {
            throw new Error("Translate channel is unavailable.");
        }
        const event: TranslateEvent = { type: "translate_finish" };
        this.bundle.textChannel.send(JSON.stringify(event));
        this.receiveTranslateEvent(event);
    }

    private receiveTranslateEvent(event: TranslateEvent): void {
        if (event.type === "translate_status" && event.status === "error") {
            if (TalkManager.getManager().getTranslateSnapshot().phase === "done") return;
            this.stop();
        }
        TalkManager.getManager().addTranslateEvent(event);
        this.translateEventCallback(event);
    }

    /** initial Offer を開始する。同一 client で進行中なら既存 flight を返し、並行 SDP 生成を防ぐ。 */
    start(): Promise<void> {
        if (this.negotiationFlight !== undefined) {
            return this.negotiationFlight;
        }
        this.diagnostics.start();
        if (this.talkMode === "translate") TalkManager.getManager().beginSession();
        this.chatMessageService.writeSystemMessage(buildRtcStartSystemMessage(this.talkMode));
        return this.runInitialNegotiation();
    }

    /** timer、candidate、DataChannel、PeerConnection を close し、遅延 callback を generation で無効化する。 */
    stop(): void {
        frontendLogger.diagnostics.state("rtc", "closed");
        frontendLogger.diagnostics.setSession();
        this.teardownGeneration("close");
        this.logger.resetRealtimeStats();
    }

    /** 送信中と差し替え待機中の両トラックへミュートを反映する。 */
    setMute(mute: boolean): void {
        this.isMuted = mute;
        // replaceTrack 待機中は sender が旧トラックを指すため、次に送るトラックも同期する。
        this.audioTrack.enabled = !mute;
        setRtcAudioMute({
            isMuted: mute,
            logger: this.logger,
            peerConnection: this.bundle.peerConnection,
        });
    }

    /**
     * 現在および将来の replacement bundle で使う audio track を差し替える。
     * replacement と競合した場合も保存した track が新 bundle へ渡る。
     */
    async replaceAudioTrack(audioTrack: MediaStreamTrack): Promise<void> {
        this.audioTrack = audioTrack;
        // 設定取得中は旧接続がすでに閉じている。次の接続に渡すトラックだけ更新する。
        if (this.generationAbortController.signal.aborted) {
            audioTrack.enabled = !this.isMuted;
            return;
        }
        await replaceRtcAudioTrack({
            audioTrack,
            isMuted: this.isMuted,
            logger: this.logger,
            peerConnection: this.bundle.peerConnection,
        });
    }

    private runInitialNegotiation(previousSessionId?: string): Promise<void> {
        const identity = this.negotiationState.beginInitial(crypto.randomUUID());
        return this.runNegotiation(identity, false, previousSessionId);
    }

    private runRestartNegotiation(requireDisconnected: boolean): Promise<void> {
        if (this.negotiationFlight !== undefined) {
            return this.negotiationFlight;
        }
        this.restarting = true;
        const generation = this.bundleGeneration;
        // 旧改訂の候補を送り終えてから更新 Offer を作る。待機中に追加された候補も同じ列で完了させる。
        const flight = (async () => {
            await this.candidateFlight.drainInFlight();
            if (!this.isCurrentGeneration(generation)) return;
            if (requireDisconnected && this.negotiationState.state !== "restartPending") return;
            const identity = this.negotiationState.beginRestart();
            this.pendingIdentity = identity;
            await this.performNegotiation(generation, identity, true);
        })().finally(() => {
            this.restarting = false;
            if (this.negotiationFlight === flight) this.negotiationFlight = undefined;
        });
        this.negotiationFlight = flight;
        return flight;
    }

    private runNegotiation(
        identity: RtcOfferIdentity,
        forceIceRestart: boolean,
        previousSessionId?: string,
    ): Promise<void> {
        this.pendingIdentity = identity;
        const generation = this.bundleGeneration;
        const flight = this.performNegotiation(
            generation,
            identity,
            forceIceRestart,
            previousSessionId,
        ).finally(() => {
            if (this.negotiationFlight === flight) {
                this.negotiationFlight = undefined;
            }
        });
        this.negotiationFlight = flight;
        return flight;
    }

    /** 接続交渉と候補書き出しを完了し、待機中に終了した世代の結果は通知しない。 */
    private async performNegotiation(
        generation: number,
        identity: RtcOfferIdentity,
        forceIceRestart: boolean,
        previousSessionId?: string,
    ): Promise<void> {
        try {
            const answer = await negotiateRtcSession({
                forceIceRestart,
                identity,
                logger: this.logger,
                peerConnection: this.bundle.peerConnection,
                previousSessionId,
                signal: this.generationAbortController.signal,
                sincroConfig: this.sincroConfig,
                talkMode: this.talkMode,
                translate: this.translateSettings,
            });
            if (!this.isCurrentGeneration(generation)) {
                return;
            }
            this.negotiationState.commitAnswer(identity, answer);
            frontendLogger.diagnostics.setSession(answer.session_id);
            const candidateFlush = this.candidateFlight.flushRevision(identity.revision);
            this.pendingIdentity = undefined;
            await candidateFlush;
            if (!this.isCurrentGeneration(generation)) return;
            // Answer と候補送信の完了だけでは DTLS を含む接続成功とは扱わない。
            if (this.bundle.peerConnection.connectionState === "connected") {
                this.diagnostics.resetFailureCapture();
                this.rtcHealthCallback();
            }
        } catch (error) {
            if (this.isCurrentGeneration(generation)) {
                await this.handleGenerationFailure(error, identity);
            }
        }
    }

    /** 世代と実状態を照合し、遅着通知や交渉完了で失敗表示を解除しない。 */
    private onConnectionState(generation: number, state: RTCPeerConnectionState): void {
        if (
            !this.isCurrentGeneration(generation) ||
            this.bundle.peerConnection.connectionState !== state
        )
            return;
        if (this.talkMode === "translate" && state === "failed") {
            this.terminalFailure(new Error("Translation connection failed."));
            return;
        }
        if (state === "connected") this.diagnostics.resetFailureCapture();
        handleRtcConnectionState({
            state,
            talkMode: this.talkMode,
            chatMessageService: this.chatMessageService,
            rtcHealthCallback: this.rtcHealthCallback,
        });
    }

    private onIceConnectionState(generation: number, state: RTCIceConnectionState): void {
        if (!this.isCurrentGeneration(generation)) {
            return;
        }
        frontendLogger.diagnostics.state("rtc", state);
        if (this.talkMode === "translate" && (state === "disconnected" || state === "failed")) {
            this.terminalFailure(new Error("Translation connection interrupted."));
            return;
        }
        handleRtcIceConnectionState({
            captureIceFailureDiagnostics: (reason) => void this.diagnostics.captureFailure(reason),
            chatMessageService: this.chatMessageService,
            onDisconnected: () => this.scheduleDisconnectedRestart(),
            onFailed: () => void this.recoverFromIceFailure(),
            onRecovered: () => {
                this.disconnectedGrace.cancel();
                this.negotiationState.restoreConnected();
            },
            rtcHealthCallback: this.rtcHealthCallback,
            state,
            talkMode: this.talkMode,
        });
    }

    private scheduleDisconnectedRestart(): void {
        if (!this.negotiationState.markRestartPending()) {
            return;
        }
        this.disconnectedGrace.schedule();
    }

    /** 猶予満了の場合だけ自然復帰を再確認し、失敗通知と候補送信を一つの再接続へ合流させる。 */
    private async recoverFromIceFailure(requireDisconnected = false): Promise<void> {
        this.disconnectedGrace.cancel();
        const flight = this.negotiationFlight;
        if (flight !== undefined) {
            if (this.restarting) return flight;
            if (
                this.negotiationState.state !== "connected" &&
                this.negotiationState.state !== "restartPending"
            ) {
                return flight;
            }
            const generation = this.bundleGeneration;
            // Answer 後の候補送信中に生じた失敗・猶予満了を保持し、同じ世代が
            // connected または restartPending で完了した場合に再評価する。
            await flight;
            if (
                !this.isCurrentGeneration(generation) ||
                (this.negotiationState.state !== "connected" &&
                    this.negotiationState.state !== "restartPending")
            ) {
                return;
            }
            if (requireDisconnected && this.negotiationState.state !== "restartPending") return;
            return this.recoverFromIceFailure(requireDisconnected);
        }
        if (this.negotiationState.mode === "legacy") {
            return this.replaceBundle(this.negotiationState.identity?.sessionId);
        }
        return this.runRestartNegotiation(requireDisconnected);
    }

    private async handleGenerationFailure(
        error: unknown,
        identity?: RtcOfferIdentity,
    ): Promise<void> {
        this.negotiationState.failGeneration();
        if (
            this.talkMode !== "translate" &&
            error instanceof RtcSignalingHttpError &&
            (error.status === 404 || error.status === 410) &&
            (error.operation === "update-offer" || error.operation === "candidate")
        ) {
            await this.replaceBundle(
                identity?.sessionId ?? this.negotiationState.identity?.sessionId,
            );
            return;
        }
        this.terminalFailure(error);
    }

    private async replaceBundle(previousSessionId?: string): Promise<void> {
        if (this.negotiationState.state === "replacing") {
            return;
        }
        this.teardownGeneration("replace");
        // 旧方式の再接続も新規セッションになる。設定画面と取得を共有し、停止後の結果は両経路で捨てる。
        const generation = this.bundleGeneration;
        const result = await resolveRtcReplacementConfig(this.configManager, this.talkMode);
        if (!this.isCurrentGeneration(generation)) return;
        if ("reason" in result) {
            this.failReplacement(result.reason);
            return;
        }
        this.sincroConfig = result.config;
        this.generationAbortController = new AbortController();
        try {
            this.bundle = this.createBundle();
        } catch (error) {
            frontendLogger.error("Failed to create replacement RTC connection.", { error });
            this.failReplacement("RTC接続の準備に失敗しました。接続を開始し直してください。");
            return;
        }
        this.sessionResetCallback();
        this.diagnostics.start();
        await this.runInitialNegotiation(previousSessionId);
    }

    /** 旧接続は解放済み。送信用トラックを停止せず、次の明示開始へ引き渡す。 */
    private failReplacement(reason: string): void {
        this.generationAbortController.abort();
        this.negotiationState.close();
        frontendLogger.diagnostics.setSession();
        this.logger.resetRealtimeStats();
        this.replacementFailedCallback(reason, this.audioTrack);
    }

    /** 再試行できない世代を終了し、猶予・診断タイマーとイベント購読を止めて失敗を通知する。 */
    private terminalFailure(error: unknown): void {
        // 翻訳は接続エラーを終端通知へ変換し、訳文・状態を保持して停止する。
        if (this.talkMode === "translate") {
            // 正常完了後は末尾音声の排出待ちを上位に委ねる。
            if (TalkManager.getManager().getTranslateSnapshot().phase === "done") return;
            this.receiveTranslateEvent({
                type: "translate_status",
                status: "error",
                code: "translator_unavailable",
            });
        } else {
            this.teardownGeneration("close");
        }
        const message = buildRtcTerminalFailureMessage(this.talkMode, error);
        this.chatMessageService.writeErrorMessage(message, true);
        this.rtcHealthCallback(message);
        // HTTP 失敗は再試行・復旧より前の通信境界で記録済み。その他の失敗だけ補う。
        if (!(error instanceof RtcSignalingHttpError)) {
            frontendLogger.diagnostic("signaling", diagnosticReason(error));
        }
        frontendLogger.error("RTC generation failed terminally.", { error });
    }

    /** 進行中世代のタイマー・診断・候補キュー・Abort・PeerConnection を一括で終了する。 */
    private teardownGeneration(mode: "close" | "replace"): void {
        const replacing = mode === "replace";
        this.disconnectedGrace.cancel();
        this.diagnostics.stop();
        this.pendingIdentity = undefined;
        if (replacing) {
            this.negotiationState.markReplacing();
        } else {
            this.negotiationState.close();
        }
        if (replacing) {
            // 旧 generation の rejected candidate chain を新 bundle へ継承しない。
            this.candidateFlight.reset();
        } else {
            this.candidateFlight.clearPendingCount();
        }
        this.generationAbortController.abort();
        // sender のトラックは bundle 解放へ任せ、差し替え待機中の新トラックだけを補完して停止する。
        if (
            !replacing &&
            !this.bundle.peerConnection
                .getSenders()
                .some((sender) => sender.track === this.audioTrack)
        ) {
            this.audioTrack.stop();
        }
        this.bundleGeneration += 1;
        closeRtcPeerConnection(
            replacing ? { ...this.bundle, stopSenderTracks: false } : this.bundle,
        );
    }

    /** 接続世代の中断通知を全ブラウザー購読へ渡し、停止・置換時に一括解除する。 */
    private createBundle(): RtcPeerConnectionBundle {
        const generation = this.bundleGeneration;
        if (this.onRemoteAudioEnd) {
            this.generationAbortController.signal.addEventListener("abort", this.onRemoteAudioEnd, {
                once: true,
            });
        }
        return createRtcPeerConnectionBundle({
            audioTrack: this.audioTrack,
            onRemoteAudioTrack: this.onRemoteAudioTrack,
            logger: this.logger,
            onConnectionStateChange: (state) => this.onConnectionState(generation, state),
            onIceConnectionStateChange: (state) => this.onIceConnectionState(generation, state),
            onTelopMessage: (msg) => this.telopChannelCallback(msg),
            onTranslateEvent:
                this.talkMode === "translate"
                    ? (event) => {
                          if (this.isCurrentGeneration(generation))
                              this.receiveTranslateEvent(event);
                      }
                    : undefined,
            onTextMessage: (msg) => this.textChannelCallback(msg),
            onSpeechCancelled: (msg) => this.speechCancelledCallback(msg),
            sendIceCandidate: (candidate) =>
                this.candidateFlight.handleCandidate(generation, candidate),
            sincroConfig: this.sincroConfig,
            signal: this.generationAbortController.signal,
        });
    }

    private isCurrentGeneration(generation: number): boolean {
        return generation === this.bundleGeneration && this.negotiationState.state !== "closed";
    }
}
