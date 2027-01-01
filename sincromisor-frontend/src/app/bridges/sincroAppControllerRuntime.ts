import type { InitialSincroCalibrationController } from "../../character/calibration/initialSincroCalibrationController";
import { SincroPoseSettingsModel } from "../../character/runtime/sincroPoseSettingsModel";
import { ChatMessageService } from "../../features/conversation/chat/model/chatMessageService";
import { TalkManager } from "../../features/conversation/talk/talkManager";
import { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import { DialogManager } from "../../features/dialog/model/dialogManager";
import { PopMessageService } from "../../features/dialog/model/popMessageService";
import type { SincroAppEvent } from "../controller/sincroAppTypes";
import { SincroController } from "../controller/sincroController";
import { SincroAppSettingsModel } from "../settings/sincroAppSettingsModel";
import type {
    SincroAppChatBridge,
    SincroAppDebugBridge,
    SincroAppDialogBridge,
    SincroAppPoseBridge,
    SincroAppRtcBridge,
    SincroAppStateBridge,
} from "./sincroAppBridges";
import { getSincroAppRightToolPanelService } from "./sincroAppRightToolPanelService";

/** アプリが使う下位サービスと、初期化処理・Reactへ公開する操作窓口。 */
export type SincroAppControllerRuntimeBundle = {
    coreController: SincroController;
    chatMessageService: ChatMessageService;
    debugConsoleManager: DebugConsoleManager;
    talkManager: TalkManager;
    popMessageService: PopMessageService;
    dialogManager: DialogManager;
    settingsModel: SincroAppSettingsModel;
    poseSettings: SincroPoseSettingsModel;
    dialogBridge: SincroAppDialogBridge;
    chatBridge: SincroAppChatBridge;
    debugBridge: SincroAppDebugBridge;
    poseBridge: SincroAppPoseBridge;
    rtcBridge: SincroAppRtcBridge;
    stateBridge: SincroAppStateBridge;
};

/**
 * 下位サービスの取得と操作窓口の組み立てを一度に行う。
 * 状態取得とRTC停止は組み立て中に呼ばず、アプリの初期化完了後の操作まで保留する。
 * 購読の開始は呼び出し元が設定の初期値を確定してから行う。
 */
export function createSincroAppRuntimeBundle(params: {
    emitEvent: (event: SincroAppEvent) => void;
    stopRTC: () => void;
    endExperience: () => void;
    calibrationController: InitialSincroCalibrationController;
    state: SincroAppStateBridge;
}): SincroAppControllerRuntimeBundle {
    const settingsModel = SincroAppSettingsModel.getShared();
    const poseSettings = new SincroPoseSettingsModel();
    const coreController = new SincroController({
        emitEvent: params.emitEvent,
        endExperience: params.endExperience,
        settingsModel,
        calibrationController: params.calibrationController,
    });
    const chatMessageService = ChatMessageService.getService();
    const debugConsoleManager = DebugConsoleManager.getManager();
    const talkManager = TalkManager.getManager();
    const popMessageService = PopMessageService.getService();
    const dialogManager = DialogManager.getManager(settingsModel);
    const rightToolPanelService = getSincroAppRightToolPanelService();

    // 公開名へ対応付け、各サービスを呼び出し時のthisとして保持し、状態や副作用は各サービスに委ねる。
    return {
        coreController,
        chatMessageService,
        debugConsoleManager,
        talkManager,
        popMessageService,
        dialogManager,
        settingsModel,
        poseSettings,
        dialogBridge: {
            applySelectedVrmFile: (file) => dialogManager.applySelectedVrmFile(file),
            setVrmDragOver: (isDragOver) => dialogManager.setVrmDragOver(isDragOver),
            close: () => dialogManager.closeDialog(),
            open: () => dialogManager.showDialog(),
            updateUserMediaAvailabilityStatus: (available, reason) =>
                settingsModel.updateUserMediaAvailabilityStatus(available, reason),
            updateCharacterAvailabilityStatus: (available) =>
                settingsModel.updateCharacterStatus(available),
            isCharacterEnabled: () => settingsModel.getSetting("enableCharacter"),
            isVREnabled: () => settingsModel.getSetting("enableVR"),
            isInspectorEnabled: () => settingsModel.getSetting("enableInspector"),
            loadVrmThumbnailBlob: () => dialogManager.loadVrmThumbnailBlob(),
            saveVrmThumbnailBlob: async (blob, isCurrent) => {
                await dialogManager.saveVrmThumbnailBlob(blob, isCurrent);
            },
            getSelectedVrmUrl: () => dialogManager.getSelectedVrmUrl(),
            setVrmModelStatus: (text) => dialogManager.setVrmModelStatus(text),
            retainVrmUrl: (url) => dialogManager.retainVrmUrl(url),
            waitForVrmSelection: () => dialogManager.waitForVrmSelection(),
        },
        chatBridge: {
            writeUnknownUserMessage: (message, isHTML) =>
                chatMessageService.writeUnknownUserMessage(message, isHTML),
            writeSystemMessage: (message, isHTML) =>
                chatMessageService.writeSystemMessage(message, isHTML),
            setSystemIcon: (iconUrl) => chatMessageService.setSystemIcon(iconUrl),
            getSnapshot: () => chatMessageService.getSnapshot(),
            dismissImportantNotice: () => chatMessageService.dismissImportantNotice(),
            subscribeSnapshot: (listener) => chatMessageService.subscribeSnapshot(listener),
        },
        debugBridge: {
            vrmDiagnostics: {
                onEmotionLog: (message) => debugConsoleManager.addTextChannelLog(message),
                onAvatarMotionProfile: (profile) =>
                    debugConsoleManager.updateAvatarMotionProfile(profile),
                onPoseRetargetFrame: (frame) =>
                    debugConsoleManager.updateSincroPoseRetargetFrame(frame),
                onComposerSummary: (summary) =>
                    debugConsoleManager.updateSincroComposerDryRunSummary(summary),
                onComposerResult: (result) =>
                    debugConsoleManager.updateSincroComposerDryRunResult(result),
            },
            setRTCStopButtonEventListener: (stopFunction) =>
                debugConsoleManager.setRTCStopButtonEventListener(stopFunction),
            getRightToolPanelState: () => rightToolPanelService.getState(),
            subscribeRightToolPanelState: (listener) => rightToolPanelService.subscribe(listener),
            openRightToolMenu: () => rightToolPanelService.openMenu(),
            closeRightToolMenu: () => rightToolPanelService.closeMenu(),
            toggleRightToolMenu: () => rightToolPanelService.toggleMenu(),
            showRightToolDebugPanel: () => rightToolPanelService.showDebugPanel(),
            hideRightToolDebugPanel: () => rightToolPanelService.hideDebugPanel(),
            toggleRightToolDebugPanel: () => rightToolPanelService.toggleDebugPanel(),
            showRightToolSettingsPanel: () => rightToolPanelService.showSettingsPanel(),
            hideRightToolSettingsPanel: () => rightToolPanelService.hideSettingsPanel(),
            toggleRightToolSettingsPanel: () => rightToolPanelService.toggleSettingsPanel(),
        },
        poseBridge: {
            getConfig: () => poseSettings.getConfig(),
            applyConfig: (config) => {
                poseSettings.applyConfig(config);
            },
            subscribe: (listener) => poseSettings.subscribe(listener),
        },
        rtcBridge: {
            stop: params.stopRTC,
            finishTranslation: () => coreController.finishTranslation(),
        },
        stateBridge: params.state,
    };
}
