import { useId } from "react";
import { unavailableTalkModeReason } from "../../../rtc/rtcBoundarySchema";
import { rtcConfigManager } from "../../../rtc/sincroRtcConfigManager";
import { SettingsButton, SettingsHelpLabel, SettingsInput } from "../primitives/settingsPrimitives";
import type { SettingsFieldProps } from "./settingsFieldTypes";
import { settingHelp } from "./settingsHelp";
import { useConversationModes } from "./useConversationModes";
import "./talkModeField.css";

/** 項目名を入力へ関連付け、変更を共通設定の適用窓口へ渡す。 */
export function TitleTextField({
    settings,
    uiState,
    onTitleChange,
    className,
    style,
}: SettingsFieldProps & { onTitleChange: (titleText: string) => void }) {
    const inputId = useId();
    return (
        <div className={className} style={style}>
            <SettingsHelpLabel htmlFor={inputId} text="タイトル" help={settingHelp.titleText} />
            <SettingsInput
                id={inputId}
                type="text"
                value={settings.titleText ?? ""}
                onChange={(event) => onTitleChange(event.target.value)}
                disabled={uiState.titleTextDisabled}
            />
        </div>
    );
}

const normalModes = [
    ["chat", "キャラクターと話す"],
    ["sincro", "キャラクターになる"],
    ["translate", "リアルタイム音声翻訳"],
] as const;
const diagnosticModes = [
    ["echo", "入力音声を折り返す"],
    ["playback", "サンプル音声を繰り返す"],
] as const;

/** 配置で提供する会話だけ選択可能にし、以前の選択と診断モードをそのまま表示する。 */
export function TalkModeField({
    settings,
    uiState,
    onTalkModeChange,
    className,
    style,
}: SettingsFieldProps & { onTalkModeChange: (talkMode: string) => void }) {
    const inputId = useId();
    const modes = useConversationModes();
    const unavailable = Array.isArray(modes)
        ? normalModes.filter(([value]) => !modes.includes(value))
        : [];
    const availabilityHint =
        modes === "failed"
            ? "会話モードを取得できませんでした。"
            : modes === undefined
              ? "利用できる会話モードを確認しています。"
              : undefined;
    const diagnostic = diagnosticModes.find(([value]) => value === settings.talkMode);
    const description =
        settings.talkMode === "echo"
            ? "ヘッドホンをご使用ください。処理後の入力音声をそのまま返します（自動ミュート無効）。"
            : settings.talkMode === "playback"
              ? "サンプル音声（VOICEVOX:ずんだもん）を繰り返します。マイク入力は再生に影響しません。"
              : undefined;
    const choice = ([value, label]: readonly [string, string]) => (
        <label key={value} htmlFor={`${inputId}-${value}`} className="talkModeField__choice">
            <input
                id={`${inputId}-${value}`}
                type="radio"
                name={inputId}
                value={value}
                checked={settings.talkMode === value}
                disabled={
                    uiState.talkModeDisabled ||
                    ((value === "chat" || value === "sincro" || value === "translate") &&
                        (!Array.isArray(modes) || !modes.includes(value)))
                }
                aria-describedby={
                    unavailable.some(([mode]) => mode === value)
                        ? `${inputId}-${value}-availability`
                        : settings.talkMode === value && description
                          ? `${inputId}-description`
                          : undefined
                }
                onChange={() => onTalkModeChange(value)}
            />
            {label}
        </label>
    );
    return (
        <fieldset className={`talkModeField ${className ?? ""}`} style={style}>
            <legend className="talkModeField__legend">体験</legend>
            {normalModes.map(choice)}
            {availabilityHint && (
                <p
                    id={`${inputId}-availability`}
                    role="status"
                    className="settingsPrimitiveFieldDescription"
                >
                    {availabilityHint}
                </p>
            )}
            {unavailable.map(([value]) => (
                <p
                    key={value}
                    id={`${inputId}-${value}-availability`}
                    role="status"
                    className="settingsPrimitiveFieldDescription"
                >
                    {Array.isArray(modes) && unavailableTalkModeReason(modes, value)}
                </p>
            ))}
            {(unavailable.length > 0 || modes === "failed") && (
                <SettingsButton
                    type="button"
                    onClick={() => {
                        // 失敗は取得状態として表示し、同じ画面から再取得できる。
                        void rtcConfigManager.getConfig().catch(() => {});
                    }}
                >
                    会話モードを再確認
                </SettingsButton>
            )}
            <details className="talkModeField__diagnostics" open={!!diagnostic}>
                <summary>音声診断{diagnostic && <span>：{diagnostic[1]}</span>}</summary>
                {diagnosticModes.map(choice)}
            </details>
            {description && (
                <p id={`${inputId}-description`} className="settingsPrimitiveFieldDescription">
                    {description}
                </p>
            )}
        </fieldset>
    );
}
