import { useEffect, useState } from "react";
import type {
    SincroAppController,
    SincroAppDialogUiState,
    SincroAppEvent,
} from "../../../app/controller";
import { getActiveSincroAppController } from "../../../app/controller/activeSincroAppController";
import { subscribeActiveSincroAppEvents } from "../../../app/react/subscribeActiveSincroAppEvents";
import { ImportantNotice } from "../../../app/shell/react/importantNotice";
import { StartupDialogFrame } from "../../../app/shell/react/overlay/startupDialogFrame";
import { ConfigurationDialogSettingsPanel } from "./configurationDialogSettingsPanel";
import { DialogPopMessages } from "./dialogPopMessages";
import { useConfigurationDialogPlatformState } from "./useConfigurationDialogPlatformState";

const defaultDialogUiState: SincroAppDialogUiState = {
    isOpen: false,
    startButtonDisabled: false,
    startButtonText: "開始",
};

/** 起動前の設定画面を描画し、有効アプリの状態に合わせてダイアログを開閉する。 */
export function ConfigurationDialog() {
    const initialController = getActiveSincroAppController();
    const [currentController, setCurrentController] = useState<SincroAppController | undefined>(
        initialController,
    );
    const [dialogUiState, setDialogUiState] = useState<SincroAppDialogUiState>(
        initialController?.state.getDialogUiState() ?? defaultDialogUiState,
    );

    useEffect(() => {
        return subscribeActiveSincroAppEvents({
            onControllerChange: (controller) => {
                setCurrentController(controller);
                setDialogUiState(controller?.state.getDialogUiState() ?? defaultDialogUiState);
            },
            onEvent: (event: SincroAppEvent) => {
                if (event.type !== "dialog_ui_state") {
                    return;
                }
                setDialogUiState(event.uiState);
            },
        });
    }, []);

    const { dialogRef } = useConfigurationDialogPlatformState({
        isOpen: dialogUiState.isOpen,
        startButtonDisabled: dialogUiState.startButtonDisabled,
        onClosed: () => {
            currentController?.dialog.close();
        },
    });

    return (
        <>
            <dialog
                id="configurationDialog"
                ref={dialogRef}
                aria-hidden={!dialogUiState.isOpen}
                aria-labelledby="configuration-dialog-title"
            >
                {dialogUiState.isOpen ? (
                    <StartupDialogFrame
                        popLayer={<DialogPopMessages />}
                        notice={<ImportantNotice />}
                    >
                        <ConfigurationDialogSettingsPanel />
                    </StartupDialogFrame>
                ) : null}
            </dialog>
            {dialogUiState.isOpen ? null : <ImportantNotice floating />}
        </>
    );
}
