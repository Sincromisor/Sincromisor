import { useEffect, useRef } from "react";
import { DialogBridgeDomAdapter } from "../model/dialogBridgeDomAdapter";

type UseConfigurationDialogPlatformStateParams = {
    isOpen: boolean;
    startButtonDisabled: boolean;
    onClosed: () => void;
};

/** DialogManagerの開閉状態を標準dialogへ同期し、開始前後のフォーカスを移す。 */
export function useConfigurationDialogPlatformState(
    params: UseConfigurationDialogPlatformStateParams,
) {
    const { isOpen, startButtonDisabled, onClosed } = params;
    const dialogRef = useRef<HTMLDialogElement | null>(null);
    const adapterRef = useRef<DialogBridgeDomAdapter | undefined>(undefined);

    if (adapterRef.current === undefined) {
        adapterRef.current = new DialogBridgeDomAdapter();
    }

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) {
            return;
        }
        return adapterRef.current?.bindDialogCloseInteractions(dialog, onClosed);
    }, [onClosed]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) {
            return;
        }
        const changed = adapterRef.current?.syncDialogOpenState(dialog, isOpen);
        if (!isOpen) {
            if (changed) document.getElementById("debugMenuButton")?.focus({ preventScroll: true });
            return;
        }
        // VRM復元中はダイアログ自体で待つ。利用者が他の項目へ移った後はフォーカスを奪わない。
        if (changed || document.activeElement === dialog) {
            const start = startButtonDisabled
                ? null
                : dialog.querySelector<HTMLButtonElement>("[data-startup-start]:enabled");
            (start ?? dialog).focus({ preventScroll: true });
        }
    }, [isOpen, startButtonDisabled]);

    return {
        dialogRef,
    };
}
