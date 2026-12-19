import { frontendLogger } from "../../shared/logging/appLogger";
import { diagnosticReason } from "../../shared/logging/browserDiagnostics";
import { ChatMessageService } from "../conversation/chat/model/chatMessageService";
import { TalkManager } from "../conversation/talk/talkManager";
import { DebugConsoleManager } from "../debug/model/debugConsoleManager";
import type { TranslateEvent, TranslateOfferSettings } from "../translate/translateTypes";
import { replaceRtcAudioTrack, setRtcAudioMute } from "./rtcAudioTrackSender";
import { unavailableTalkModeReason } from "./rtcBoundarySchema";
import { RtcBundleDiagnostics } from "./rtcBundleDiagnostics";
import { handleRtcConnectionState, handleRtcIceConnectionState } from "./rtcConnectionStateHandler";
import { RtcDisconnectedGraceTimer } from "./rtcDisconnectedGraceTimer";
import { sendRtcIceCandidate } from "./rtcIceCandidateSender";
import type { ChatMessage, TelopChannelMessage } from "./rtcMessage";
import { negotiateRtcSession } from "./rtcNegotiation";
import { RtcNegotiationStateMachine, type RtcOfferIdentity } from "./rtcNegotiationStateMachine";
import {
    createRtcPeerConnectionBundle,
    type RtcPeerConnectionBundle,
} from "./rtcPeerConnectionFactory";
import { closeRtcPeerConnection } from "./rtcPeerConnectionShutdown";
import { RtcSignalingHttpError } from "./rtcSignalingHttp";
import {
    rtcConfigManager,
    type SincroRTCConfig,
    type SincroRTCConfigManager,
} from "./sincroRtcConfigManager";

// reason: structure-threshold-exception bundle generationとsignaling flightを別ownerへ分けると、session/revision/candidateのatomicなfailure境界が複数classへ分散するため。
/**
 * 1つの論理RTC接続についてPeerConnection bundleとsignaling stateを所有する。
 *
 * Pion sessionでは同一bundle上のICE restartをsingle-flightで行う。session消失または
 * legacy切断だけは旧bundleをcloseして新bundleのinitial Offerへ移る。terminal failure後の
 * 自動再接続は行わず、上位AppControllerによる新しいclient/startを復旧境界とする。
 */
export class RTCTalkClient {
    private audioTrack: MediaStreamTrack;
    private bundle: RtcPeerConnectionBundle;
    private bundleGeneration = 0;
    private candidateSendFlight: Promise<void> = Promise.resolve();
    // Answer待ちとHTTP送信待ちを合算し、接続世代の候補保持を64件までに制限する。
    private pendingCandidateCount = 0;
    private readonly chatMessageService = ChatMessageService.getService();
    private readonly diagnostics: RtcBundleDiagnostics;
    private readonly disconnectedGrace: RtcDisconnectedGraceTimer;
    private generationAbortController = new AbortController();
    private isMuted = false;
    private readonly logger = DebugConsoleManager.getManager();
    private negotiationFlight?: Promise<void>;
    // 更新開始前の旧候補待機中も、重複した失敗通知を同じ更新処理へ合流させる。
    private restarting = false;
    private negotiationState = new RtcNegotiationStateMachine();
    private pendingIdentity?: RtcOfferIdentity;
    private sincroConfig: SincroRTCConfig;
    private readonly talkMode: string;

    /** 翻訳イベントの追加購読窓口。 */
    translateEventCallback: (event: TranslateEvent) => void = () => {};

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
        TalkManager.getManager().addTranslateEvent(event);
        this.translateEventCallback(event);
    }

    /** telop_ch受信を上位conversation/character層へ通知する差し替え可能callback。 */
    telopChannelCallback: (msg: TelopChannelMessage) => void = () => {};
    /** text_ch受信を上位conversation層へ通知する差し替え可能callback。 */
    textChannelCallback: (msg: ChatMessage) => void = () => {};
    /** 新しい接続世代の受信開始前に、上位の発話順序などセッション固有状態を破棄する。 */
    sessionResetCallback: () => void = () => {};
    /** 置換を開始できないときは最新の送信トラックを開始制御に返し、利用者の再試行を待つ。 */
    replacementFailedCallback: (reason: string, track: MediaStreamTrack) => void = () => {};
    /** 接続復帰時は引数なし、terminal/degraded時は表示message付きでhealth UIへ通知する。 */
    rtcHealthCallback: (message?: string) => void = () => {};

    /**
     * 初期audio trackとsignaling設定からbundleを作る。network I/Oはstartまで行わない。
     */
    constructor(
        sincroConfig: SincroRTCConfig,
        audioTrack: MediaStreamTrack,
        talkMode: string,
        private readonly configManager: Pick<
            SincroRTCConfigManager,
            "getConfig"
        > = rtcConfigManager,
        private readonly onRemoteAudioTrack?: Parameters<
            typeof createRtcPeerConnectionBundle
        >[0]["onRemoteAudioTrack"],
        private readonly onRemoteAudioEnd?: () => void,
        private readonly translateSettings?: TranslateOfferSettings,
    ) {
        this.audioTrack = audioTrack;
        this.sincroConfig = sincroConfig;
        this.talkMode = talkMode;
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

    /**
     * initial Offerを開始する。同一clientで進行中なら既存flightを返し、並行SDP生成を防ぐ。
     */
    start(): Promise<void> {
        if (this.negotiationFlight !== undefined) {
            return this.negotiationFlight;
        }
        this.diagnostics.start();
        if (this.talkMode === "translate") TalkManager.getManager().beginSession();
        this.chatMessageService.writeSystemMessage(
            this.talkMode === "echo"
                ? "入力音声の折り返し診断に接続します。認識・合成には接続しません。"
                : this.talkMode === "playback"
                  ? "サンプル音声を繰り返します。既定音声: VOICEVOX:ずんだもん。"
                  : "音声認識・合成システムに接続します。",
        );
        return this.runInitialNegotiation();
    }

    /**
     * timer、candidate、DataChannel、PeerConnectionをcloseし、遅延callbackをgenerationで無効化する。
     */
    stop(): void {
        this.disconnectedGrace.cancel();
        this.diagnostics.stop();
        frontendLogger.diagnostics.state("rtc", "closed");
        frontendLogger.diagnostics.setSession();
        this.negotiationState.close();
        this.pendingCandidateCount = 0;
        this.generationAbortController.abort();
        this.stopPendingAudioTrack();
        this.pendingIdentity = undefined;
        this.bundleGeneration += 1;
        closeRtcPeerConnection(this.bundle);
        this.logger.resetRealtimeStats();
    }

    /** 送信中と差し替え待機中の両トラックへミュートを反映する。 */
    setMute(mute: boolean): void {
        this.isMuted = mute;
        // replaceTrack待機中はsenderが旧トラックを指すため、次に送るトラックも同期する。
        this.audioTrack.enabled = !mute;
        setRtcAudioMute({
            isMuted: mute,
            logger: this.logger,
            peerConnection: this.bundle.peerConnection,
        });
    }

    /**
     * 現在および将来のreplacement bundleで使うaudio trackを差し替える。
     * replacementと競合した場合も保存したtrackが新bundleへ渡る。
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
        // 旧改訂の候補を送り終えてから更新Offerを作る。待機中に追加された候補も同じ列で完了させる。
        const flight = (async () => {
            let candidates: Promise<void>;
            do {
                candidates = this.candidateSendFlight;
                await candidates;
            } while (candidates !== this.candidateSendFlight);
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
            const candidateFlush = this.flushCandidates(identity.revision);
            this.pendingIdentity = undefined;
            await candidateFlush;
            if (!this.isCurrentGeneration(generation)) return;
            // Answerと候補送信の完了だけではDTLSを含む接続成功とは扱わない。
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

    private async flushCandidates(revision: number): Promise<void> {
        const identity = this.negotiationState.identity;
        if (identity?.sessionId === undefined) {
            throw new Error("RTC candidate flush requires an assigned session.");
        }
        const sessionId = identity.sessionId;
        const generation = this.bundleGeneration;
        const queuedCandidates = this.negotiationState.drainCandidates(revision);
        // Answer前queueとAnswer後candidateを同じPromise chainへ載せ、revision内のFIFOを維持する。
        this.candidateSendFlight = this.candidateSendFlight.then(async () => {
            for (const queued of queuedCandidates) {
                await this.sendCandidate(queued.candidate, sessionId, revision, generation);
            }
        });
        await this.candidateSendFlight;
    }

    /** 現世代の候補をAnswer前は蓄積し、確定後は同じ送信列へ追加する。 */
    private onIceCandidate(generation: number, candidate: RTCIceCandidateInit | null): void {
        if (!this.isCurrentGeneration(generation)) {
            return;
        }
        if (this.pendingCandidateCount >= 64) {
            void this.handleGenerationFailure(
                new Error("RTC candidate queue overflow."),
                this.pendingIdentity,
            );
            return;
        }
        this.pendingCandidateCount += 1;
        const normalized =
            candidate !== null && (candidate.candidate ?? "").trim() === "" ? null : candidate;
        const revision = this.pendingIdentity?.revision ?? this.negotiationState.identity?.revision;
        const sessionId = this.negotiationState.identity?.sessionId;
        if (
            revision === undefined ||
            sessionId === undefined ||
            this.pendingIdentity !== undefined
        ) {
            try {
                this.negotiationState.enqueueCandidate(normalized, revision ?? 1);
            } catch (error) {
                void this.handleGenerationFailure(error, this.pendingIdentity);
            }
            return;
        }
        this.candidateSendFlight = this.candidateSendFlight
            .then(() => this.sendCandidate(normalized, sessionId, revision, generation))
            .catch((error) => {
                // 中断された旧世代のHTTP失敗で、新接続や停止後の表示を変更しない。
                if (this.isCurrentGeneration(generation)) {
                    return this.handleGenerationFailure(error);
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
        if (!this.isCurrentGeneration(generation)) {
            return;
        }
        try {
            await sendRtcIceCandidate({
                candidate,
                logger: this.logger,
                offerRevision: revision,
                sessionId,
                signal: this.generationAbortController.signal,
                sincroConfig: this.sincroConfig,
            });
        } finally {
            if (this.isCurrentGeneration(generation)) this.pendingCandidateCount -= 1;
        }
    }

    /** 世代と実状態を照合し、遅着通知や交渉完了で失敗表示を解除しない。 */
    private onConnectionState(generation: number, state: RTCPeerConnectionState): void {
        if (
            !this.isCurrentGeneration(generation) ||
            this.bundle.peerConnection.connectionState !== state
        )
            return;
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
            // Answer後の候補送信中に生じた失敗・猶予満了を保持し、同じ世代が
            // connectedまたはrestartPendingで完了した場合に再評価する。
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
        this.negotiationState.markReplacing();
        this.generationAbortController.abort();
        this.disconnectedGrace.cancel();
        this.diagnostics.stop();
        this.pendingIdentity = undefined;
        // 旧generationのrejected candidate chainを新bundleへ継承しない。
        this.candidateSendFlight = Promise.resolve();
        this.pendingCandidateCount = 0;
        this.bundleGeneration += 1;
        closeRtcPeerConnection({
            ...this.bundle,
            stopSenderTracks: false,
        });
        // 旧方式の再接続も新規セッションになる。設定画面と取得を共有し、停止後の結果は両経路で捨てる。
        const generation = this.bundleGeneration;
        let config: SincroRTCConfig;
        try {
            config = await this.configManager.getConfig();
        } catch {
            // 設定取得側が詳細を記録する。利用者には再試行できる理由だけを伝える。
            if (this.isCurrentGeneration(generation))
                this.failReplacement(
                    "RTCの接続設定を取得できませんでした。接続を開始し直してください。",
                );
            return;
        }
        if (!this.isCurrentGeneration(generation)) return;
        const reason = unavailableTalkModeReason(config.conversationModes, this.talkMode);
        if (reason) {
            this.failReplacement(reason);
            return;
        }
        this.sincroConfig = config;
        this.generationAbortController = new AbortController();
        try {
            this.bundle = this.createBundle();
        } catch (error) {
            frontendLogger.error("Failed to create replacement RTC connection.", { error });
            this.failReplacement("RTC接続の準備に失敗しました。接続を開始し直してください。");
            return;
        }
        if (this.talkMode === "translate") TalkManager.getManager().beginSession();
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
        this.disconnectedGrace.cancel();
        this.diagnostics.stop();
        this.pendingIdentity = undefined;
        this.negotiationState.close();
        this.pendingCandidateCount = 0;
        this.generationAbortController.abort();
        this.stopPendingAudioTrack();
        this.bundleGeneration += 1;
        closeRtcPeerConnection(this.bundle);
        const target = this.talkMode === "echo" ? "入力音声の折り返し診断" : "RTCサーバー";
        // 素材不良は再接続で復旧しない。HTTP境界の固定状態を日本語の案内へ変換し、
        // サーバー内部のファイルパスや合成情報をUIへ公開しない。
        const message =
            this.talkMode === "playback"
                ? "サンプル音声の再生を開始できませんでした。RTCサーバーの接続と再生素材（voice.opus・synthesis.json）を確認してください。"
                : `${target}への接続に失敗しました。${String(error)}`;
        this.chatMessageService.writeErrorMessage(message, true);
        this.rtcHealthCallback(message);
        // HTTP失敗は再試行・復旧より前の通信境界で記録済み。その他の失敗だけ補う。
        if (!(error instanceof RtcSignalingHttpError)) {
            frontendLogger.diagnostic("signaling", diagnosticReason(error));
        }
        frontendLogger.error("RTC generation failed terminally.", { error });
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
                    ? (event) => this.receiveTranslateEvent(event)
                    : undefined,
            onTextMessage: (msg) => this.textChannelCallback(msg),
            sendIceCandidate: (candidate) => this.onIceCandidate(generation, candidate),
            sincroConfig: this.sincroConfig,
            signal: this.generationAbortController.signal,
        });
    }

    /** senderのトラックはbundle解放へ任せ、差し替え待機中の新トラックだけを補完して停止する。 */
    private stopPendingAudioTrack(): void {
        if (
            !this.bundle.peerConnection
                .getSenders()
                .some((sender) => sender.track === this.audioTrack)
        ) {
            this.audioTrack.stop();
        }
    }

    private isCurrentGeneration(generation: number): boolean {
        return generation === this.bundleGeneration && this.negotiationState.state !== "closed";
    }
}
