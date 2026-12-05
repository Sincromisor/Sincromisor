import { useState } from "react";
import { resetSincroAppSettings } from "../../../../app/settings/sincroAppSettingsReset";
import { SettingsButton } from "../primitives/settingsActionControls";

/** 起動前後で同じ削除確認・進捗・再実行の案内を表示する。 */
export function ResetSettingsButton() {
    const [pending, setPending] = useState(false);
    const [failed, setFailed] = useState(false);
    const reset = async () => {
        setPending(true);
        setFailed(false);
        try {
            await resetSincroAppSettings();
        } catch {
            // 削除処理が記録した失敗を、部分削除と再実行の案内へ切り替える。
            setFailed(true);
        } finally {
            setPending(false);
        }
    };
    return (
        <div>
            <SettingsButton
                tone="danger"
                type="button"
                disabled={pending}
                onClick={() => void reset()}
            >
                {pending ? "初期設定に戻しています…" : "すべて初期設定に戻す"}
            </SettingsButton>
            {failed && (
                <p role="alert">
                    初期化に失敗しました。一部だけ削除されている可能性があるため、設定の保存を止めています。もう一度お試しください。
                </p>
            )}
        </div>
    );
}
