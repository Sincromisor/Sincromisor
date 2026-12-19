import type { LookingGlassRuntimeConfig } from "../../character/lookingGlass/lookingGlassRuntimeConfig";
import type {
    SincroAppDialogUiState,
    SincroAppDialogVrmUiState,
    SincroAppSettingsSnapshot,
    SincroAppSettingsUiHints,
    SincroAppSettingsUiState,
    SincroAppStartupSettingsCapabilities,
    SincroAppStartupSettingsStatus,
} from "../controller/sincroAppTypes";

/** 通常設定モデルが所有するキー。別所有のLooking Glass実行時設定を除く。 */
export type SincroAppSettingKey =
    | "talkMode"
    | "translateDirection"
    | "translateVoicePreset"
    | "titleText"
    | "audioInputDeviceId"
    | "videoInputDeviceId"
    | "sceneId"
    | "windowMonth"
    | "windowHour"
    | "windowWeather"
    | "windowQuality"
    | "enableCharacter"
    | "enableTalk"
    | "muteMicrophone"
    | "enableCharacterGaze"
    | "enableSincroPoseTracking"
    | "forceSincroPoseTracking"
    | "mediaPipeDelegate"
    | "vrmQualityMode"
    | "enableAutoMute"
    | "enableNoiseSuppression"
    | "enableEchoCancellation"
    | "enableAutoGainControl"
    | "enableVadGate"
    | "enableVenueNoiseMode"
    | "enableInspector"
    | "enableVR"
    | "characterMotionScale"
    | "sincroPoseRetargetScale"
    | "characterEyeTrackingScale";

/** 通常設定モデルの値。公開スナップショットと同じキーの型を使う。 */
export type SincroAppSettings = Pick<SincroAppSettingsSnapshot, SincroAppSettingKey>;

export type SincroAppNumericSettingKey =
    | "characterMotionScale"
    | "sincroPoseRetargetScale"
    | "characterEyeTrackingScale"
    | "lgTileHeight"
    | "lgNumViews"
    | "lgTargetY"
    | "lgTargetZ"
    | "lgTargetDiam"
    | "lgDepthiness"
    | "lgFovyDeg";

type SincroAppNumericSettingConstraints = {
    min: number;
    max: number;
    step: number;
};

/** 両ページの初期値と「標準」プリセットで共有するLooking Glassの構図。 */
export const defaultSincroAppLookingGlassRuntimeConfig: LookingGlassRuntimeConfig = {
    tileHeight: 512,
    numViews: 45,
    // Portraitで同梱モデルの目元を視差ゼロの面に合わせ、頭から太ももまでを映す。
    targetY: 1.13,
    targetZ: 0.074,
    targetDiam: 1.09,
    depthiness: 0.85,
    fovyDeg: 24,
};

/** 初回起動と保存値のない設定に使う通常設定の既定値。 */
export const defaultSincroAppSettings: SincroAppSettings = {
    talkMode: "chat",
    translateDirection: "ja2en",
    translateVoicePreset: "self",
    titleText: "Sincromisor",
    audioInputDeviceId: undefined,
    videoInputDeviceId: undefined,
    enableCharacter: true,
    enableTalk: true,
    muteMicrophone: false,
    enableCharacterGaze: true,
    enableSincroPoseTracking: true,
    forceSincroPoseTracking: false,
    mediaPipeDelegate: "auto",
    vrmQualityMode: "auto",
    enableAutoMute: false,
    enableNoiseSuppression: true,
    enableEchoCancellation: true,
    enableAutoGainControl: false,
    // 初回利用時に誤検出で音声が途切れないよう、ローカル VAD gate は明示 opt-in にする。
    enableVadGate: false,
    enableVenueNoiseMode: false,
    enableInspector: false,
    enableVR: false,
    sceneId: "room",
    windowMonth: "live",
    windowHour: "live",
    windowWeather: "sunny",
    windowQuality: "auto",
    characterMotionScale: 0.72,
    sincroPoseRetargetScale: 0.68,
    characterEyeTrackingScale: 0.68,
};

export const defaultSincroAppSettingsSnapshot: SincroAppSettingsSnapshot = {
    ...defaultSincroAppSettings,
    lgTileHeight: defaultSincroAppLookingGlassRuntimeConfig.tileHeight,
    lgNumViews: defaultSincroAppLookingGlassRuntimeConfig.numViews,
    lgTargetY: defaultSincroAppLookingGlassRuntimeConfig.targetY,
    lgTargetZ: defaultSincroAppLookingGlassRuntimeConfig.targetZ,
    lgTargetDiam: defaultSincroAppLookingGlassRuntimeConfig.targetDiam,
    lgDepthiness: defaultSincroAppLookingGlassRuntimeConfig.depthiness,
    lgFovyDeg: defaultSincroAppLookingGlassRuntimeConfig.fovyDeg,
};

export const defaultSincroAppSettingsUiState: SincroAppSettingsUiState = {
    titleTextDisabled: false,
    talkModeDisabled: false,
    audioInputDeviceDisabled: false,
    videoInputDeviceDisabled: false,
    enableCharacterDisabled: false,
    enableTalkDisabled: false,
    enableCharacterGazeDisabled: false,
    forceSincroPoseTrackingDisabled: false,
    enableAutoMuteDisabled: false,
    enableNoiseSuppressionDisabled: false,
    enableEchoCancellationDisabled: false,
    enableAutoGainControlDisabled: false,
    enableVadGateDisabled: false,
    enableVenueNoiseModeDisabled: false,
    enableInspectorDisabled: false,
    enableVRDisabled: false,
};

export const defaultSincroAppSettingsUiHints: SincroAppSettingsUiHints = {};

export const defaultSincroAppStartupSettingsStatus: SincroAppStartupSettingsStatus = {
    requiresRestart: false,
    willApplyOnNextStart: false,
    changedKeys: [],
};

export const defaultSincroAppStartupSettingsCapabilities: SincroAppStartupSettingsCapabilities = {
    enableTalk: false,
    enableInspector: false,
    enableVR: false,
};

export const defaultSincroAppDialogUiState: SincroAppDialogUiState = {
    isOpen: false,
    startButtonDisabled: false,
    startButtonText: "開始",
};

export const defaultSincroAppDialogVrmUiState: SincroAppDialogVrmUiState = {
    isDragOver: false,
    isSelectionPending: true,
    vrmStatusText: "開始準備中: 前回のVRMを復元しています",
};

/** 機器とページの利用可否が届く前の操作制限。設定モデルの初期状態に使う。 */
export const defaultSincroAppSettingsDisabledState: Record<SincroAppSettingKey, boolean> = {
    titleText: false,
    talkMode: false,
    translateDirection: false,
    translateVoicePreset: false,
    audioInputDeviceId: false,
    videoInputDeviceId: false,
    // Character/Gaze/AutoMute は runtime controller から利用可否が届くまで無効として扱う。
    enableCharacter: true,
    enableTalk: false,
    muteMicrophone: false,
    enableCharacterGaze: true,
    enableSincroPoseTracking: false,
    forceSincroPoseTracking: false,
    mediaPipeDelegate: false,
    vrmQualityMode: false,
    enableAutoMute: true,
    enableNoiseSuppression: false,
    enableEchoCancellation: false,
    enableAutoGainControl: false,
    enableVadGate: false,
    enableVenueNoiseMode: false,
    enableInspector: false,
    enableVR: false,
    sceneId: false,
    windowMonth: false,
    windowHour: false,
    windowWeather: false,
    windowQuality: false,
    characterMotionScale: false,
    sincroPoseRetargetScale: false,
    characterEyeTrackingScale: false,
};

/** 利用者入力の範囲と刻み。動作量は1%単位で正規化し、検証済み保存値の復元には丸めを適用しない。 */
export const sincroAppNumericSettingConstraints: Record<
    SincroAppNumericSettingKey,
    SincroAppNumericSettingConstraints
> = {
    characterMotionScale: { min: 0, max: 1.2, step: 0.01 },
    sincroPoseRetargetScale: { min: 0, max: 1.2, step: 0.01 },
    characterEyeTrackingScale: { min: 0, max: 1.2, step: 0.01 },
    lgTileHeight: { min: 256, max: 2048, step: 1 },
    lgNumViews: { min: 8, max: 64, step: 1 },
    lgTargetY: { min: -2, max: 4, step: 0.01 },
    lgTargetZ: { min: -1, max: 2, step: 0.001 },
    lgTargetDiam: { min: 0.1, max: 3, step: 0.01 },
    lgDepthiness: { min: 0, max: 4, step: 0.05 },
    lgFovyDeg: { min: 5, max: 80, step: 0.5 },
};

export function createDefaultSincroAppSettingsSnapshot(): SincroAppSettingsSnapshot {
    return { ...defaultSincroAppSettingsSnapshot };
}

/** 各設定モデルへ独立した既定値のコピーを渡す。 */
export function createDefaultSincroAppSettings(): SincroAppSettings {
    return { ...defaultSincroAppSettings };
}

export function createDefaultSincroAppSettingsUiState(): SincroAppSettingsUiState {
    return { ...defaultSincroAppSettingsUiState };
}

export function createDefaultSincroAppStartupSettingsStatus(): SincroAppStartupSettingsStatus {
    return {
        ...defaultSincroAppStartupSettingsStatus,
        changedKeys: [...defaultSincroAppStartupSettingsStatus.changedKeys],
    };
}

export function createDefaultSincroAppStartupSettingsCapabilities(): SincroAppStartupSettingsCapabilities {
    return { ...defaultSincroAppStartupSettingsCapabilities };
}
