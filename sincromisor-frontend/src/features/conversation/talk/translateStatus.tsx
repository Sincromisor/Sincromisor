import { useEffect, useState } from "react";
import { getActiveSincroAppController } from "../../../app/controller/activeSincroAppController";
import { SettingsButton } from "../../settings/react/primitives/settingsActionControls";
import { TalkManager } from "./talkManager";
import type { TranslateConversationSnapshot } from "./translateConversationState";

/** 翻訳の遅延・終了待ちと異常を表示し、即時終了操作と併用できるようにする。 */
export function TranslateStatus() {
    const [snapshot, setSnapshot] = useState<TranslateConversationSnapshot>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        const manager = TalkManager.getManager();
        setSnapshot(manager.getTranslateSnapshot());
        const unsubscribe = manager.subscribeTranslate((_event, value) => setSnapshot(value));
        const reset = manager.subscribe((event) => {
            if (event.type === "session_started") {
                setSnapshot(manager.getTranslateSnapshot());
                setFailed(false);
            }
        });
        return () => {
            unsubscribe();
            reset();
        };
    }, []);
    return (
        snapshot && (
            <TranslateStatusView
                snapshot={snapshot}
                failed={failed}
                finish={() => {
                    try {
                        getActiveSincroAppController()?.rtc.finishTranslation();
                    } catch {
                        // 送信に失敗した場合も即時終了を選べる状態で案内する。
                        setFailed(true);
                    }
                }}
            />
        )
    );
}

/** 表示状態と終了操作を受け取り、通知の優先度を支援技術へ伝える。 */
export function TranslateStatusView({
    snapshot,
    failed,
    finish,
}: {
    snapshot: TranslateConversationSnapshot;
    failed: boolean;
    finish: () => void;
}) {
    if ((snapshot.phase === "waiting" && !snapshot.late) || snapshot.phase === "done")
        return undefined;
    return (
        <div className="settingsPrimitiveFieldStack">
            {snapshot.late && <p role="status">翻訳が遅れています。</p>}
            {snapshot.phase === "finishing" && <p role="status">残りの翻訳を受け取っています。</p>}
            {(failed || snapshot.phase === "error") && (
                <p role="alert">翻訳を続けられません。終了して接続し直してください。</p>
            )}
            {(snapshot.phase === "ready" || snapshot.phase === "finishing") && (
                <SettingsButton
                    type="button"
                    disabled={snapshot.phase === "finishing"}
                    onClick={finish}
                >
                    話し終えて終了
                </SettingsButton>
            )}
        </div>
    );
}
