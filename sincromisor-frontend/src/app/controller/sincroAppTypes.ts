import type { LookingGlassRuntimeConfig } from "../../character/lookingGlass/lookingGlassRuntimeConfig";
import type { LookingGlassStateEventDetail } from "../../character/lookingGlass/lookingGlassWebXrState";
import type { ConversationSceneId } from "../../character/scene/conversationScenes";
import type { VrmRenderQualityPreset } from "../../character/scene/vrmAdaptiveQualityTiers";
import type { WindowSettings } from "../../character/scene/windowEnvironment";
import type { ChatMessageViewRecord } from "../../features/conversation/chat/model/chatMessageService";
import type { TelopTextSegment } from "../../features/conversation/talk/talkManager";
import type { DialogUiState, DialogVrmUiState } from "../../features/dialog/model/dialogManager";
import type { DialogPopEvent } from "../../features/dialog/model/popMessageService";
import type { CameraQualityScore } from "../../features/gaze/trackingRuntime/cameraQualityScore";
import type { MediaPipeDelegatePreference } from "../../features/gaze/trackingRuntime/mediaPipeDelegate";
import type { MediaUsageState } from "../../features/media/userMedia/userMediaAcquisition";
import type { ChatMessage, TelopChannelMessage } from "../../features/rtc/rtcMessage";
import type {
    TranslateDirection,
    TranslateVoicePreset,
} from "../../features/translate/translateTypes";
import type { AppSettingsUiHints, AppSettingsUiState } from "../settings/sincroAppSettingsPolicy";
import type { SincroAudioInputState } from "./sincroAudioInputState";
import type { SincroRtcStartState } from "./sincroRtcSessionController";

// SincroAppController を境界にした UI 向けの共通型定義。
// React UI / initializer / helper 群で同じ契約を共有するために Controller 本体から分離している。
export type SincroAppLifecycleState = "idle" | "starting" | "running" | "stopping" | "stopped";

/** RTC接続と独立した体験・機器の実使用状態。終了後は取得要求も休止する。 */
export type SincroAppMediaState = {
    experienceActive: boolean;
    microphone: MediaUsageState;
    camera: MediaUsageState;
};

/** 開始準備を機器・較正より先に待ち、確定後に同期開始の前後処理を行う。 */
export type SincroAppStartHooks = {
    /** 停止・終了・選択変更・解除で取り消される開始準備。共有保存処理の取消しには使わない。 */
    prepareStart?: (signal: AbortSignal) => Promise<void> | undefined;
    /** 体験が稼働中のまま描画デバイス喪失から描画だけを再試行する。受理した場合 true。 */
    retryRender?: () => boolean;
    onRelease?: () => void;
    beforeStart?: () => void;
    afterStart?: () => void;
};

export type SincroAppSettingsSnapshot = WindowSettings & {
    titleText: string;
    talkMode: string;
    /** 翻訳接続の入出力言語。次回接続時のOfferへ反映する。 */
    translateDirection: TranslateDirection;
    /** 声色見本の選択。見本音声自体は専用保存領域に保持する。 */
    translateVoicePreset: TranslateVoicePreset;
    audioInputDeviceId: string | undefined;
    videoInputDeviceId: string | undefined;
    enableCharacter: boolean;
    enableTalk: boolean;
    /** ページ内だけで保持する手動の送信ミュート。 */
    muteMicrophone: boolean;
    enableCharacterGaze: boolean;
    enableSincroPoseTracking: boolean;
    forceSincroPoseTracking: boolean;
    /** MediaPipe トラッカー群の推論委譲先。サーバー同居時は `"cpu"` で GPU 競合を回避する。 */
    mediaPipeDelegate: MediaPipeDelegatePreference;
    /** VRM 描画品質プリセット。`"low-gpu"` は 30 fps 上限・低解像度・輪郭/影省略を適用する。 */
    vrmQualityMode: VrmRenderQualityPreset;
    enableAutoMute: boolean;
    enableNoiseSuppression: boolean;
    enableEchoCancellation: boolean;
    enableAutoGainControl: boolean;
    enableVadGate: boolean;
    enableVenueNoiseMode: boolean;
    enableInspector: boolean;
    enableVR: boolean;
    sceneId: ConversationSceneId;
    characterMotionScale: number;
    sincroPoseRetargetScale: number;
    characterEyeTrackingScale: number;
    lgTileHeight: number;
    lgNumViews: number;
    lgTargetY: number;
    lgTargetZ: number;
    lgTargetDiam: number;
    lgDepthiness: number;
    lgFovyDeg: number;
};

// 設定モデルの操作可否と案内をアプリ窓口でも共有する。
export type SincroAppSettingsUiState = AppSettingsUiState;
export type SincroAppSettingsUiHints = AppSettingsUiHints;
export type SincroAppDialogUiState = DialogUiState;
export type SincroAppDialogVrmUiState = DialogVrmUiState;
export type SincroAppDialogPopMessage = DialogPopEvent;

export type SincroAppStartupSettingsStatus = {
    requiresRestart: boolean;
    willApplyOnNextStart: boolean;
    changedKeys: Array<"enableTalk" | "enableInspector" | "enableVR">;
};

export type SincroAppStartupSettingsCapabilities = {
    enableTalk: boolean;
    enableInspector: boolean;
    enableVR: boolean;
};

export type SincroAppLookingGlassConfigStatus = {
    pendingForNextSession: boolean;
    reloadRecommended: boolean;
    changedKeys: Array<keyof LookingGlassRuntimeConfig>;
    reloadRecommendedKeys: Array<keyof LookingGlassRuntimeConfig>;
    nextSessionKeys: Array<keyof LookingGlassRuntimeConfig>;
};

export type SincroAppLookingGlassEventDetail = LookingGlassStateEventDetail;

export type SincroAppLookingGlassConfigUpdatedEventDetail = {
    config: LookingGlassRuntimeConfig;
    changedKeys: Array<keyof LookingGlassRuntimeConfig>;
};

// AppController が UI 層へ配信する統一イベント。
// singleton manager / service ごとの差分をこの union へ吸収し、React 側の購読先を一本化する。
// camera quality の observedAtMs は UI hysteresis の唯一の clock であり、consumer 側で再採時しない。
export type SincroAppEvent =
    | { type: "audio_input_state"; state: SincroAudioInputState }
    | { type: "rtc_start_state"; state: SincroRtcStartState }
    | { type: "media_state"; state: SincroAppMediaState }
    | {
          type: "lifecycle";
          state: SincroAppLifecycleState;
      }
    | {
          type: "chat_message";
          message: ChatMessage;
          viewRecord: ChatMessageViewRecord;
      }
    | {
          type: "system_message";
          message: ChatMessage;
          viewRecord: ChatMessageViewRecord;
      }
    | {
          type: "error_message";
          message: ChatMessage;
          viewRecord: ChatMessageViewRecord;
      }
    | {
          type: "chat_system_icon";
          iconUrl: string;
      }
    | {
          type: "local_vad_state";
          isSpeech: boolean;
      }
    | {
          type: "gaze_status";
          faceX?: number;
          faceY?: number;
          facing?: number;
          watching?: boolean;
      }
    | {
          type: "camera-quality-changed";
          quality: CameraQualityScore;
          observedAtMs: number;
      }
    | {
          type: "camera-quality-reset";
      }
    | {
          type: "rtc_event_log";
          message: string;
      }
    | {
          type: "rtc_state";
          iceConnectionState?: string;
          signalingState?: string;
      }
    | {
          type: "connection_state";
          value:
              | "idle"
              | "starting"
              | "connecting"
              | "connected"
              | "degraded"
              | "input_failed"
              | "rtc_start_failed"
              | "stopping"
              | "stopped";
          detail?: string;
      }
    | {
          type: "learned_vad_state";
          status: string;
          probability?: number;
      }
    | {
          type: "telop_message";
          message: TelopChannelMessage;
      }
    | {
          type: "settings_snapshot";
          settings: SincroAppSettingsSnapshot;
      }
    | {
          type: "dialog_ui_state";
          uiState: SincroAppDialogUiState;
      }
    | {
          type: "dialog_vrm_ui_state";
          uiState: SincroAppDialogVrmUiState;
      }
    | {
          type: "dialog_pop_message";
          message: SincroAppDialogPopMessage;
      }
    | {
          type: "startup_settings_status";
          status: SincroAppStartupSettingsStatus;
      }
    | {
          type: "startup_settings_capabilities";
          capabilities: SincroAppStartupSettingsCapabilities;
      }
    | {
          type: "looking_glass_state";
          state: SincroAppLookingGlassEventDetail["state"];
          code?: SincroAppLookingGlassEventDetail["code"];
          message?: SincroAppLookingGlassEventDetail["message"];
      }
    | {
          type: "looking_glass_config_status";
          status: SincroAppLookingGlassConfigStatus;
      };

export type { ChatMessageViewRecord, TelopTextSegment };
