import { useCallback } from "react";
import type { SincroAppController, SincroAppEvent } from "../../../app/controller";
import { getActiveSincroAppController } from "../../../app/controller/activeSincroAppController";
import { useSincroAppControllerSettingsState } from "../../../app/react/useSincroAppControllerSettingsState";
import { useSincroMediaDeviceState } from "../../../app/react/useSincroMediaDeviceState";
import { unavailableTalkModeReason } from "../../rtc/rtcBoundarySchema";
import { useConversationModes } from "../../settings/react/fields/useConversationModes";
import { useTranslateVoiceAvailability } from "../../translate/useTranslateVoiceAvailability";
import { buildConfigurationDialogActions } from "./configurationDialogActions";
import {
    applyConfigurationDialogUiEvent,
    hydrateConfigurationDialogUiFromController,
} from "./configurationDialogEventSubscription";
import {
    useConfigurationDialogStateSetters,
    useConfigurationDialogUiSnapshots,
} from "./configurationDialogStateGroups";

/** 起動前画面に必要な設定・機器・VRM選択を購読し、有効アプリへの操作を返す。 */
export function useConfigurationDialogSettingsState() {
    const initialController = getActiveSincroAppController();
    const dialogState = useConfigurationDialogUiSnapshots(initialController);
    const dialogSetters = useConfigurationDialogStateSetters(dialogState);
    const hydrateDialogUi = useCallback(
        (controller: SincroAppController) => {
            hydrateConfigurationDialogUiFromController(controller, dialogSetters);
        },
        [dialogSetters],
    );
    const applyDialogUiEvent = useCallback(
        (event: SincroAppEvent) => {
            applyConfigurationDialogUiEvent(event, dialogSetters);
        },
        [dialogSetters],
    );
    const controllerState = useSincroAppControllerSettingsState({
        initialController,
        onControllerHydrated: hydrateDialogUi,
        onEvent: applyDialogUiEvent,
    });
    const {
        snapshot: mediaDeviceSnapshot,
        audioInputSelection,
        videoInputSelection,
        refreshDevices,
    } = useSincroMediaDeviceState({
        audioInputDeviceId: controllerState.settings.audioInputDeviceId,
        videoInputDeviceId: controllerState.settings.videoInputDeviceId,
    });

    const modes = useConversationModes();
    const unavailable =
        Array.isArray(modes) && unavailableTalkModeReason(modes, controllerState.settings.talkMode);
    const voiceAvailable = useTranslateVoiceAvailability(
        controllerState.settings.talkMode === "translate" &&
            controllerState.settings.translateVoicePreset === "custom",
    );
    const actions = buildConfigurationDialogActions(controllerState.currentController);

    return {
        currentController: controllerState.currentController,
        lifecycleState: controllerState.lifecycleState,
        connectionState: controllerState.connectionState,
        settings: controllerState.settings,
        settingsUiState: controllerState.settingsUiState,
        settingsUiHints: controllerState.settingsUiHints,
        dialogVrmUiState: dialogState.dialogVrmUiState,
        dialogUiState:
            unavailable || !voiceAvailable
                ? {
                      ...dialogState.dialogUiState,
                      startButtonDisabled: true,
                      startButtonText: "開始できません",
                      startButtonHint: unavailable
                          ? "体験を選び直してください。"
                          : "声色見本を登録してください。",
                  }
                : dialogState.dialogUiState,
        startupSettingsStatus: controllerState.startupSettingsStatus,
        startupSettingsCapabilities: controllerState.startupSettingsCapabilities,
        mediaDeviceSnapshot,
        audioInputSelection,
        videoInputSelection,
        refreshDevices,
        ...actions,
    };
}
