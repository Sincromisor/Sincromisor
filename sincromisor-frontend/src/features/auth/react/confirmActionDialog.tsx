import { useEffect, useId, useRef } from "react";

type ConfirmActionDialogProps = {
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    cancelLabel?: string;
    pending?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
};

/**
 * 破壊的操作の確認を行うネイティブ `<dialog>` モーダル。
 *
 * ブラウザー標準のトップレイヤー・フォーカス封じ込め・Esc 解除をそのまま利用し、
 * 安全側のキャンセル操作へ初期フォーカスを置いて誤操作を防ぐ。
 */
export function ConfirmActionDialog({
    open,
    title,
    description,
    confirmLabel,
    cancelLabel = "キャンセル",
    pending = false,
    onConfirm,
    onCancel,
}: ConfirmActionDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const descriptionId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (open) {
            if (!dialog.open) {
                dialog.showModal();
            }
            return;
        }
        if (dialog.open) {
            dialog.close();
        }
    }, [open]);

    const handleClose = () => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const result = dialog.returnValue;
        // Esc 閉じ時に前回の returnValue が残留しないよう直ちに初期化する。
        dialog.returnValue = "";
        if (result === "confirm") {
            onConfirm();
        } else {
            onCancel();
        }
    };

    return (
        <dialog
            ref={dialogRef}
            className="sincroPortalDialog"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            onClose={handleClose}
        >
            <div className="sincroPortalDialog__body">
                <h1 id={titleId} className="sincroPortalDialog__title">
                    {title}
                </h1>
                <p id={descriptionId} className="sincroPortalDialog__description">
                    {description}
                </p>
                <form method="dialog" className="sincroPortalDialog__actions">
                    <button
                        type="submit"
                        value="cancel"
                        className="sincroPortalButton sincroPortalButton--secondary"
                        disabled={pending}
                        // biome-ignore lint/a11y/noAutofocus: 破壊的操作の確認では安全側のキャンセルへ初期フォーカスを置く。
                        autoFocus
                    >
                        {cancelLabel}
                    </button>
                    <button
                        type="submit"
                        value="confirm"
                        className="sincroPortalButton sincroPortalButton--danger"
                        disabled={pending}
                    >
                        {pending ? "処理中..." : confirmLabel}
                    </button>
                </form>
            </div>
        </dialog>
    );
}
