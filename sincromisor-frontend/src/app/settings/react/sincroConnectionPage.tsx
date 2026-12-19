import { unavailableTalkModeReason } from "../../../features/rtc/rtcBoundarySchema";
import { useConversationModes } from "../../../features/settings/react/fields/useConversationModes";
import { SettingsButton } from "../../../features/settings/react/primitives/settingsActionControls";
import {
    connectionStatusLabel,
    createStartupOptionHint,
    createTalkModeReconnectHint,
} from "../../../features/settings/react/sections/settingsConnectionText";
import { useTranslateVoiceAvailability } from "../../../features/translate/useTranslateVoiceAvailability";
import { useSincroExperienceState } from "../../react/useSincroExperienceState";
import type { SincroControlPanelPageProps } from "./sincroControlPanelTypes";

const usageLabels = { idle: "未使用", requesting: "取得中", active: "使用中" };

type ConnectionPageProps = {
    panelState: Pick<
        SincroControlPanelPageProps["panelState"],
        | "settings"
        | "connectionState"
        | "startupSettingsStatus"
        | "lifecycleState"
        | "hasActiveController"
        | "startAction"
        | "stopAction"
    >;
};

/** 全分類から見える固定領域に実機器の使用状態と、RTCだけの接続操作を置く。 */
export function ConnectionSettingsPage({ panelState }: ConnectionPageProps) {
    const { media } = useSincroExperienceState();
    const reconnectHint =
        panelState.connectionState.value === "rtc_start_failed"
            ? ""
            : createTalkModeReconnectHint(panelState.lifecycleState);
    return (
        <div className="settingsPrimitiveFieldStack">
            <div className="settingsPrimitiveButtonRow" role="status" aria-label="機器の使用状態">
                <span>マイク {usageLabels[media.microphone]}</span>
                <span>カメラ {usageLabels[media.camera]}</span>
            </div>
            <ConnectionStatusCard
                value={panelState.connectionState.value}
                // 失敗理由は重要通知に一度だけ表示し、固定領域には状態名と既存の再試行を残す。
                detail={
                    panelState.connectionState.value === "input_failed"
                        ? ""
                        : (panelState.connectionState.detail ?? "")
                }
                startupOptionHint={createStartupOptionHint(panelState.startupSettingsStatus)}
            />
            {reconnectHint ? (
                <p className="settingsPrimitiveFieldDescription">{reconnectHint}</p>
            ) : null}
            <ConnectionActionButtons panelState={panelState} />
        </div>
    );
}

type ConnectionStatusCardProps = {
    value: string;
    detail: string;
    startupOptionHint: string;
};

function ConnectionStatusCard({ value, detail, startupOptionHint }: ConnectionStatusCardProps) {
    return (
        <div className="settingsPrimitiveConnectionStatus" role="status">
            <div style={{ fontWeight: 700, lineHeight: 1.3 }}>{connectionStatusLabel(value)}</div>
            {detail ? <div style={{ opacity: 0.78, lineHeight: 1.45 }}>{detail}</div> : null}
            {startupOptionHint ? (
                <div style={{ opacity: 0.72, lineHeight: 1.45 }}>{startupOptionHint}</div>
            ) : null}
        </div>
    );
}

/** 未提供の体験では開始を無効にする。設定で選び直すか配置を再確認すると、最新の候補で開始可否を判定し直す。 */
function ConnectionActionButtons({ panelState }: ConnectionPageProps) {
    const modes = useConversationModes();
    const unavailable =
        Array.isArray(modes) && unavailableTalkModeReason(modes, panelState.settings.talkMode);
    const voiceAvailable = useTranslateVoiceAvailability(
        panelState.settings.talkMode === "translate" &&
            panelState.settings.translateVoicePreset === "custom",
    );
    const inputFailed = panelState.connectionState.value === "input_failed";
    const rtcStartFailed = panelState.connectionState.value === "rtc_start_failed";
    const alreadyStarting =
        panelState.lifecycleState === "starting" || panelState.lifecycleState === "running";
    return (
        <div className="settingsPrimitiveButtonRow">
            {!voiceAvailable && <p role="status">声色見本を登録してください。</p>}
            <SettingsButton
                type="button"
                tone="primary"
                onClick={panelState.startAction}
                disabled={
                    !panelState.hasActiveController ||
                    !!unavailable ||
                    !voiceAvailable ||
                    (alreadyStarting && !inputFailed && !rtcStartFailed)
                }
            >
                {inputFailed ? "マイクを再試行" : rtcStartFailed ? "接続を再試行" : "開始"}
            </SettingsButton>
            <SettingsButton
                type="button"
                onClick={panelState.stopAction}
                disabled={!panelState.hasActiveController}
            >
                停止
            </SettingsButton>
        </div>
    );
}
