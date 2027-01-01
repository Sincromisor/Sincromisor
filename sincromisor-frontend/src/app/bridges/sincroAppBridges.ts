import type { SincroPoseRetargetConfig } from "../../character/retargeting/sincroPoseRetargeter";
import type { SincroPoseTuningConfig } from "../../character/runtime/sincroPoseSettingsModel";
import type { UserMediaUnavailableReason } from "../settings/sincroAppSettingsMediaDevices";

/** アプリから初期化処理とReactへ公開する操作窓口。サービスの所有権は移さない。 */

/** ダイアログ操作とVRM保存・現在の起動設定を取得する窓口。 */
export type SincroAppDialogBridge = {
    applySelectedVrmFile: (file: File) => void;
    setVrmDragOver: (isDragOver: boolean) => void;
    close: () => void;
    open: () => void;
    updateUserMediaAvailabilityStatus: (
        available: boolean,
        reason?: UserMediaUnavailableReason,
    ) => void;
    updateCharacterAvailabilityStatus: (available: boolean) => void;
    isCharacterEnabled: () => boolean;
    isVREnabled: () => boolean;
    isInspectorEnabled: () => boolean;
    loadVrmThumbnailBlob: () => Promise<Blob | undefined>;
    saveVrmThumbnailBlob: (blob: Blob, isCurrent: () => boolean) => Promise<void>;
    getSelectedVrmUrl: () => string;
    setVrmModelStatus: (text: string | undefined) => void;
    /** 読込終端までURLを保持し、冪等な利用終了通知を返す。 */
    retainVrmUrl: (url: string) => () => void;
    /** 初期復元・選択保存が未確定の間だけ共有Promiseを返す。 */
    waitForVrmSelection: () => Promise<void> | undefined;
};

/** チャットの書き込みとReactのスナップショット購読に使う窓口。 */
export type SincroAppChatBridge = {
    dismissImportantNotice: () => void;
    writeUnknownUserMessage: (message: string, isHTML?: boolean) => void;
    writeSystemMessage: (message: string, isHTML?: boolean) => void;
    setSystemIcon: (iconUrl: string) => void;
    getSnapshot: () => import("../../features/conversation/chat/model/chatMessageService").ChatMessageSnapshot;
    subscribeSnapshot: (listener: () => void) => () => void;
};

/** 診断画面の停止操作と右側パネルの表示・購読を扱う窓口。 */
export type SincroAppDebugBridge = {
    vrmDiagnostics: import("../../character/vrmCharacter/vrmDiagnostics").VRMDiagnostics;
    setRTCStopButtonEventListener: (stopFunction: () => void) => void;
    getRightToolPanelState: () => import("./sincroAppRightToolPanelService").RightToolPanelState;
    subscribeRightToolPanelState: (listener: () => void) => () => void;
    openRightToolMenu: () => void;
    closeRightToolMenu: () => void;
    toggleRightToolMenu: () => void;
    showRightToolDebugPanel: () => void;
    hideRightToolDebugPanel: () => void;
    toggleRightToolDebugPanel: () => void;
    showRightToolSettingsPanel: () => void;
    hideRightToolSettingsPanel: () => void;
    toggleRightToolSettingsPanel: () => void;
};

/** アプリが管理する状態遷移を経由してRTCを停止する窓口。 */
export type SincroAppRtcBridge = {
    /** 残りの翻訳を受け取ってから終了する。 */
    finishTranslation: () => void;
    stop: () => void;
};

/** シーン設定と、設定購読とは別に保持する画面状態の取得窓口。 */
export type SincroAppStateBridge = {
    getSettingsSnapshot: () => import("../controller/sincroAppTypes").SincroAppSettingsSnapshot;
    getDialogUiState: () => import("../controller/sincroAppTypes").SincroAppDialogUiState;
    getDialogVrmUiState: () => import("../controller/sincroAppTypes").SincroAppDialogVrmUiState;
    getStartupSettingsStatus: () => import("../controller/sincroAppTypes").SincroAppStartupSettingsStatus;
    getTelopTextSegmentsSnapshot: () => import("../controller/sincroAppTypes").TelopTextSegment[];
};

/** アプリ専用の姿勢設定モデルをシーンへ公開する。診断表示や保存には依存しない。 */
export type SincroAppPoseBridge = {
    getConfig: () => SincroPoseTuningConfig;
    applyConfig: (config: Partial<SincroPoseRetargetConfig>) => void;
    subscribe: (listener: (config: Partial<SincroPoseRetargetConfig>) => void) => () => void;
};
