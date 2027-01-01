import { CharacterBehaviorState } from "../../character/behavior/characterBehaviorState";
import { AudioLipSyncController } from "../../features/audio/audioLipSync/audioLipSyncController";
import { attachRemoteAudioLipSync } from "../../features/audio/audioLipSync/remoteAudioLipSyncAdapter";
import type { TalkManager } from "../../features/conversation/talk/talkManager";
import type { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import { usesAudioLipSync } from "../../features/rtc/rtcBoundarySchema";
import type { ChatMessage, TelopPayload } from "../../features/rtc/rtcMessage";
import { RTCTalkClient } from "../../features/rtc/rtcTalkClient";
import { buildRtcStopSystemMessage } from "../../features/rtc/rtcTalkModeMessages";
import type {
    SincroRTCConfig,
    SincroRTCConfigManager,
} from "../../features/rtc/sincroRtcConfigManager";
import type { TranslateOfferSettings } from "../../features/translate/translateTypes";
import { frontendLogger } from "../../shared/logging/appLogger";
import { prepareRtcConnection, RtcPreparationError } from "./rtcConnectionPreparation";
import type { SincroAppSettingsSnapshot } from "./sincroAppTypes";
import { TranslateSession } from "./translateSession";

/** RTCクライアント生成前の開始状態。PeerConnectionの通信状態からは判定できない。 */
export type SincroRtcStartState =
    { status: "idle" | "loading" | "ready" } | { status: "failed"; reason: string };

/**
 * 設定取得を待つ開始要求とRTC接続を所有し、会話表示・診断・キャラクター状態へ受信結果を渡す。
 * 停止時は開始世代を失効させ、取得完了後に古い音声トラックで接続を作らない。
 */
export class SincroRtcSessionController {
    private readonly debugConsoleManager: Pick<DebugConsoleManager, "setLocalAudioTrack">;
    private readonly talkManager: Pick<
        TalkManager,
        "addTextChannelMessage" | "addTelopChannelMessage" | "beginSession"
    > &
        Partial<Pick<TalkManager, "cancelSpeech">>;
    private readonly rtcConfigManager: Pick<SincroRTCConfigManager, "getConfig">;
    private readonly characterBehaviorState: CharacterBehaviorState;
    private rtcc?: RTCTalkClient;
    private audioLipSync?: AudioLipSyncController;
    private generation = 0;
    private readonly translation = new TranslateSession();
    /** 設定待機中・設定失敗後に保持する、音声入力側の送信用トラックへの参照。 */
    private pendingAudioTrack?: MediaStreamTrack;
    private startState: SincroRtcStartState = { status: "idle" };
    private activeTalkMode = "chat";
    private manuallyMuted = false;
    private automaticallyMuted = false;

    constructor(
        debugConsoleManager: Pick<DebugConsoleManager, "setLocalAudioTrack">,
        talkManager: Pick<
            TalkManager,
            "addTextChannelMessage" | "addTelopChannelMessage" | "beginSession"
        > &
            Partial<Pick<TalkManager, "cancelSpeech">>,
        rtcConfigManager: Pick<SincroRTCConfigManager, "getConfig">,
        private readonly onStartState: (state: SincroRtcStartState) => void = () => {},
        private readonly getSettings: () => Pick<
            SincroAppSettingsSnapshot,
            "translateDirection" | "translateVoicePreset"
        > = () => ({ translateDirection: "ja2en", translateVoicePreset: "self" }),
        private readonly endTranslation: () => void = () => {},
    ) {
        this.debugConsoleManager = debugConsoleManager;
        this.talkManager = talkManager;
        this.rtcConfigManager = rtcConfigManager;
        this.characterBehaviorState = CharacterBehaviorState.getManager();
    }

    /** 利用者操作中に音声コンテキストを準備する。 */
    prepareAudioLipSync(signal?: AbortSignal): void {
        this.audioLipSync ??= new AudioLipSyncController();
        const controller = this.audioLipSync;
        signal?.addEventListener(
            "abort",
            () => {
                if (this.audioLipSync === controller) this.releaseAudioLipSync();
            },
            { once: true },
        );
        void controller.prepare();
    }

    /** 残りの訳文を受け取る終了要求を送信する。 */
    finishTranslation(): void {
        this.translation.finish();
    }

    /** 設定取得と音声入力の準備を合わせ、停止済みの開始要求は接続を生成せず破棄する。 */
    async start(audioTrack: MediaStreamTrack, talkMode: string): Promise<void> {
        const generation = ++this.generation;
        this.rtcc?.stop();
        this.rtcc = undefined;
        this.translation.clear();
        this.pendingAudioTrack = audioTrack;
        this.activeTalkMode = talkMode;
        this.notifyStart({ status: "loading" });
        if (generation !== this.generation) return;
        try {
            const prepared = await prepareRtcConnection(
                () => this.rtcConfigManager.getConfig(),
                talkMode,
                this.getSettings(),
            );
            if (generation !== this.generation) return;
            const track = this.pendingAudioTrack;
            if (!track) return;
            // 事前準備後の配置変更にも、今回受理した設定を適用する。
            if (usesAudioLipSync(talkMode, prepared.config.lipSyncSource)) {
                if (!this.audioLipSync) this.prepareAudioLipSync();
                const controller = this.audioLipSync;
                if (controller)
                    this.characterBehaviorState.setAudioLipSyncReader(() => controller.readFrame());
            } else this.releaseAudioLipSync();
            this.connect(prepared.config, track, talkMode, prepared.translate);
        } catch (error) {
            if (generation !== this.generation) return;
            if (error instanceof RtcPreparationError) {
                // 例外の原因に音声見本が含まれる可能性があるため、固定文言で準備失敗を通知する。
                frontendLogger.error("RTC connection preparation failed.");
                this.failStart(error.reason);
            } else this.failClientInitialization(error);
            return;
        }
        if (generation !== this.generation) return;
        this.pendingAudioTrack = undefined;
        this.notifyStart({ status: "ready" });
    }

    /** 保持中の音声がある場合、選び直した会話モードで接続準備だけを再試行する。 */
    retryStart(talkMode: string): boolean {
        if (this.startState.status !== "failed" || !this.pendingAudioTrack) return false;
        void this.start(this.pendingAudioTrack, talkMode);
        return true;
    }

    /** 同期的な準備失敗を処理する。非同期の接続交渉失敗はRTCTalkClientが所有する。 */
    private failClientInitialization(error: unknown): void {
        // 生成済みクライアントを解放すると送信用トラックも停止するため、再試行時に取得し直す。
        const client = this.rtcc;
        if (client) {
            this.pendingAudioTrack = undefined;
            this.rtcc = undefined;
            try {
                client.stop();
            } catch (cleanupError) {
                frontendLogger.error("Failed to clean up partially initialized RTC client.", {
                    cleanupError,
                });
            }
        }
        frontendLogger.error("Failed to initialize RTC client.", { error });
        this.failStart("RTC接続の準備に失敗しました。接続を開始し直してください。");
    }

    /** 開始準備の失敗を通常表示へ伝え、次の明示操作まで接続を作らない。 */
    private failStart(reason: string): void {
        this.releaseAudioLipSync();
        this.characterBehaviorState.setErrorSource("rtc", reason);
        this.notifyStart({ status: "failed", reason });
    }

    private notifyStart(state: SincroRtcStartState): void {
        this.startState = state;
        this.onStartState(state);
    }

    /** 設定確定後に受信通知とミュートを配線し、交渉を開始する。 */
    private connect(
        config: SincroRTCConfig,
        audioTrack: MediaStreamTrack,
        talkMode: string,
        translate?: TranslateOfferSettings,
    ): void {
        // フロント側の入力音量を可視化できるよう、ローカルトラックをデバッグへ渡す。
        this.debugConsoleManager.setLocalAudioTrack(audioTrack);
        this.activeTalkMode = talkMode;
        this.automaticallyMuted = false;
        // 診断は通信モードであり、キャラクターの動作分類はchatとして扱う。
        this.characterBehaviorState.setTalkMode(
            talkMode === "echo" || talkMode === "playback" ? "chat" : talkMode,
        );
        this.characterBehaviorState.clearErrorSource("rtc");

        const controller = this.audioLipSync;
        const rtcc = new RTCTalkClient({
            sincroConfig: config,
            audioTrack,
            talkMode,
            configManager: this.rtcConfigManager,
            onRemoteAudioTrack:
                controller &&
                ((track, signal) => attachRemoteAudioLipSync(controller, track, signal)),
            onRemoteAudioEnd: controller && (() => void controller.dispose()),
            translateSettings: translate,
        });
        rtcc.replacementFailedCallback = (reason, track) => {
            if (this.rtcc !== rtcc) return;
            // 旧接続の解放後も音声入力は有効なので、初回の設定取得失敗と同じ再試行へ戻す。
            this.rtcc = undefined;
            this.pendingAudioTrack = track;
            this.failStart(reason);
        };
        this.bindSessionChannels(rtcc, talkMode);
        rtcc.sessionResetCallback = () => {
            if (translate) this.translation.bind(rtcc, this.endTranslation);
            this.bindSessionChannels(rtcc, talkMode);
        };
        rtcc.rtcHealthCallback = (message) => {
            if (message === undefined) {
                this.characterBehaviorState.clearErrorSource("rtc");
                return;
            }
            this.characterBehaviorState.setErrorSource("rtc", message);
        };
        if (translate) this.translation.bind(rtcc, this.endTranslation);
        this.rtcc = rtcc;
        this.applyMute();
        void rtcc.start();
    }

    /** 接続準備中・準備失敗後または接続中のトラックを差し替え、音量監視も新トラックへ移す。 */
    replaceAudioTrack(audioTrack: MediaStreamTrack): void {
        this.debugConsoleManager.setLocalAudioTrack(audioTrack);
        if (this.pendingAudioTrack !== undefined) this.pendingAudioTrack = audioTrack;
        void this.rtcc?.replaceAudioTrack(audioTrack);
    }

    /** 設定待機中の開始要求を失効させ、取得側が所有するトラックを保持して生成済み接続を停止する。 */
    stop(): void {
        ++this.generation;
        this.translation.clear();
        if (this.activeTalkMode === "translate") this.talkManager.beginSession();
        this.releaseAudioLipSync();
        this.pendingAudioTrack = undefined;
        this.rtcc?.stop();
        this.rtcc = undefined;
        this.notifyStart({ status: "idle" });
        this.characterBehaviorState.setErrorSource(
            "rtc",
            buildRtcStopSystemMessage(this.activeTalkMode),
        );
    }

    /** 視線による自動ミュートは診断中に無視する。接続開始時のモードを使い、設定変更だけでは切り替えない。 */
    setAutoMute(mute: boolean): void {
        this.automaticallyMuted =
            this.activeTalkMode !== "echo" && this.activeTalkMode !== "playback" && mute;
        this.applyMute();
    }

    /** 手動ミュートは全モードで優先し、機器差し替えや再接続にもRTCTalkClientが引き継ぐ。 */
    setManualMute(mute: boolean): void {
        this.manuallyMuted = mute;
        this.applyMute();
    }

    /** 解析を止めて描画側から旧接続の口形を読まなくする。 */
    private releaseAudioLipSync(): void {
        if (!this.audioLipSync) return;
        void this.audioLipSync.dispose();
        this.audioLipSync = undefined;
        this.characterBehaviorState.setAudioLipSyncReader(undefined);
    }

    private applyMute(): void {
        this.rtcc?.setMute(this.manuallyMuted || this.automaticallyMuted);
    }

    /** 接続開始とセッション置換のたびに、発話番号とテロップの受信順を新しい世代で扱う。 */
    private bindSessionChannels(rtcc: RTCTalkClient, talkMode: string): void {
        this.talkManager.beginSession();
        rtcc.textChannelCallback = (chatMsg: ChatMessage) => {
            this.talkManager.addTextChannelMessage(chatMsg, talkMode);
        };
        rtcc.speechCancelledCallback = (cancelMsg) => {
            this.talkManager.cancelSpeech?.(cancelMsg.speech_id, cancelMsg.reason);
        };
        // telop_ch は非順序・非再送のため、順不同の遅延パケットで旧発話や過去時刻の口形へ戻さない。
        let speechID = -1;
        let timestamp = -1;
        const receiveTelop = (vcMsg: TelopPayload) => {
            if (
                this.rtcc !== rtcc ||
                rtcc.telopChannelCallback !== receiveTelop ||
                vcMsg.speech_id < speechID ||
                (vcMsg.speech_id === speechID && vcMsg.timestamp < timestamp)
            ) {
                return;
            }
            speechID = vcMsg.speech_id;
            timestamp = vcMsg.timestamp;
            this.talkManager.addTelopChannelMessage(vcMsg);
        };
        rtcc.telopChannelCallback = receiveTelop;
    }
}
