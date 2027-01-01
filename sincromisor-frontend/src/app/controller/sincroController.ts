import type { InitialSincroCalibrationController } from "../../character/calibration/initialSincroCalibrationController";
import { ChatMessageService } from "../../features/conversation/chat/model/chatMessageService";
import { TalkManager } from "../../features/conversation/talk/talkManager";
import { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import { rtcConfigManager } from "../../features/rtc/sincroRtcConfigManager";
import type { SincroAppSettingsModel } from "../settings/sincroAppSettingsModel";
import type { SincroAppSettingsPersistence } from "../settings/sincroAppSettingsPersistence";
import type { SincroAppEvent, SincroAppMediaState } from "./sincroAppTypes";
import { SincroAudioInputController } from "./sincroAudioInputController";
import { SincroCharacterGazeController } from "./sincroCharacterGazeController";
import { SincroRtcSessionController } from "./sincroRtcSessionController";

type SincroControllerOptions = {
    calibrationController: InitialSincroCalibrationController;
    settingsModel: SincroAppSettingsModel;
    emitEvent: (event: SincroAppEvent) => void;
    endExperience?: () => void;
};

/** アプリの音声・追跡・RTCを接続する。追跡終了だけを較正へ返し、音声・RTC失敗は独立して扱う。 */
export class SincroController {
    private generation = 0;
    /** マイクを維持したまま、取得完了時に接続してよいかをRTCの明示操作で決める。 */
    private rtcRequested = false;
    private mediaState: SincroAppMediaState = {
        experienceActive: false,
        microphone: "idle",
        camera: "idle",
    };
    private readonly emitEvent: (event: SincroAppEvent) => void;
    private readonly settingsModel: SincroAppSettingsModel;
    private readonly debugConsoleManager: DebugConsoleManager;
    private readonly chatMessageService: ChatMessageService;
    private readonly audioInputController: SincroAudioInputController;
    private readonly rtcSessionController: SincroRtcSessionController;
    private readonly unsubscribeMuteSettings: () => void;
    private readonly characterGazeController: SincroCharacterGazeController;

    constructor(options: SincroControllerOptions) {
        this.emitEvent = options.emitEvent;
        this.settingsModel = options.settingsModel;
        this.debugConsoleManager = DebugConsoleManager.getManager();
        this.chatMessageService = ChatMessageService.getService();
        const talkManager = TalkManager.getManager();
        void rtcConfigManager.getConfig().catch((err: unknown) => {
            this.chatMessageService.writeErrorMessage(
                `WebRTCの設定の取得に失敗しました。 - ${err}`,
            );
        });
        this.audioInputController = new SincroAudioInputController(
            this.settingsModel,
            this.debugConsoleManager,
            this.chatMessageService,
        );
        this.characterGazeController = new SincroCharacterGazeController(
            this.settingsModel,
            this.debugConsoleManager,
            this.chatMessageService,
            options.emitEvent,
            options.calibrationController,
        );
        this.rtcSessionController = new SincroRtcSessionController(
            this.debugConsoleManager,
            talkManager,
            rtcConfigManager,
            (state) => this.emitEvent({ type: "rtc_start_state", state }),
            () => this.settingsModel.getSettings(),
            options.endExperience,
        );
        this.audioInputController.setUsageCallback((microphone) =>
            this.updateMediaState({ microphone }),
        );
        this.characterGazeController.setUsageCallback((camera) =>
            this.updateMediaState({ camera }),
        );
        // 手動ミュートは接続中にも反映し、診断時の自動ミュート抑止とは独立して保持する。
        this.unsubscribeMuteSettings = this.settingsModel.subscribeSettingsChange(() => {
            this.rtcSessionController.setManualMute(
                this.settingsModel.getSetting("muteMicrophone"),
            );
            if (!this.settingsModel.getSetting("enableAutoMute"))
                this.rtcSessionController.setAutoMute(false);
        });
    }

    /** 明示開始時に受信音声の再生を準備する。 */
    prepareAudioLipSync(signal?: AbortSignal): void {
        this.rtcSessionController.prepareAudioLipSync(signal);
    }

    /** 翻訳音声の排出を待つ終了要求を送る。 */
    finishTranslation(): void {
        this.rtcSessionController.finishTranslation();
    }

    /** 通常設定確定後、音声取得を開始する前に保存された診断調整を適用する。 */
    restoreAudioTuning(persistence: SincroAppSettingsPersistence): void {
        this.audioInputController.restoreTuning(persistence);
    }

    /** カメラ追跡と音声取得を独立して開始し、音声取得成功時だけRTCへ進む。 */
    start(onTrackingStopped: (reason: string) => void): void {
        if (!this.mediaState.experienceActive) {
            this.updateMediaState({ experienceActive: true });
        }
        this.startCharacterGaze(onTrackingStopped);
        this.retryAudioInput();
    }

    /** 音声だけを取得し直す。追跡・較正・シーンの開始は繰り返さない。 */
    retryAudioInput(): void {
        this.rtcRequested = true;
        const generation = ++this.generation;
        let hadReadyInput = false;
        this.emitEvent({ type: "audio_input_state", state: { status: "acquiring" } });
        if (generation !== this.generation) return;
        this.audioInputController.start(
            (audioTrack: MediaStreamTrack) => {
                if (generation !== this.generation || !this.mediaState.experienceActive) {
                    audioTrack.stop();
                    return;
                }
                hadReadyInput = true;
                this.emitEvent({ type: "audio_input_state", state: { status: "ready" } });
                if (this.rtcRequested && generation === this.generation) this.startRTC(audioTrack);
            },
            (audioTrack: MediaStreamTrack) => {
                if (generation !== this.generation || !this.mediaState.experienceActive) {
                    audioTrack.stop();
                    return;
                }
                if (this.rtcRequested) this.rtcSessionController.replaceAudioTrack(audioTrack);
            },
            (reason) => {
                if (generation !== this.generation || !this.mediaState.experienceActive) return;
                // 元のマイクを失ったら、古い音声で待機・送信する接続も終了する。
                // 追跡は継続し、マイクの明示再試行で現在の入力から接続し直す。
                if (hadReadyInput && this.rtcRequested) this.stopRTC();
                this.emitEvent({ type: "audio_input_state", state: { status: "failed", reason } });
            },
        );
    }

    /** 生成済み音声トラックと接続開始時点の会話モードでWebRTC接続を開始する。 */
    startRTC(audioTrack: MediaStreamTrack): void {
        this.rtcSessionController.setManualMute(this.settingsModel.getSetting("muteMicrophone"));
        this.rtcSessionController.start(audioTrack, this.settingsModel.getSetting("talkMode"));
    }

    /** 接続準備の失敗だけを回復し、追跡や較正を維持したまま最新モードで接続する。 */
    retryRTC(): void {
        // クライアント準備中の例外で送信用トラックまで停止済みなら音声から回復する。
        if (!this.rtcSessionController.retryStart(this.settingsModel.getSetting("talkMode"))) {
            this.retryAudioInput();
        }
    }

    /** 取得中のマイクは体験に残し、後着したトラックからの接続も止める。 */
    stopRTC(): void {
        this.rtcRequested = false;
        this.rtcSessionController.stop();
    }

    /** RTC停止とは別に、取得世代を失効させ全機器・音声処理・追跡を終了する。 */
    endExperience(): void {
        this.rtcRequested = false;
        ++this.generation;
        this.updateMediaState({ experienceActive: false });
        this.emitEvent({ type: "audio_input_state", state: { status: "idle" } });
        // 一つの所有者が失敗しても他の資源を解放し、全て試みた後で失敗を呼出元へ返す。
        const errors: unknown[] = [];
        for (const release of [
            () => this.rtcSessionController.stop(),
            () => this.audioInputController.stop(),
            () => this.debugConsoleManager.stopAudioMeters(),
            () => this.characterGazeController.stop(),
        ]) {
            try {
                release();
            } catch (error) {
                errors.push(error);
            }
        }
        if (errors.length > 0)
            throw Object.assign(new Error("Could not end all experience resources"), {
                cause: errors,
            });
    }

    private updateMediaState(partial: Partial<SincroAppMediaState>): void {
        this.mediaState = { ...this.mediaState, ...partial };
        this.emitEvent({ type: "media_state", state: { ...this.mediaState } });
    }

    // 顔認識を開始し、視線・AutoMute状態をデバッグUIとRTC mute制御へ反映する。
    private startCharacterGaze(onTrackingStopped: (reason: string) => void): void {
        this.characterGazeController.start((mute) => {
            this.rtcSessionController.setAutoMute(mute);
        }, onTrackingStopped);
    }

    /** アプリ差し替えで古い追跡通知を無効化する。RTC停止のリソース範囲は変えない。 */
    releaseTrackingSubscriptions(): void {
        this.unsubscribeMuteSettings();
        this.characterGazeController.releaseSubscriptions();
    }
}
