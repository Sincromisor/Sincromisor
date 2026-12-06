import { useId } from "react";
import type { ApplySettingsFn } from "../../../../app/controller";
import { WindowBackdrop } from "../../../../app/shell/windowBackdrop";
import {
    type WindowSettings,
    type WindowWeather,
    windowQualityModes,
    windowWeatherTypes,
} from "../../../../character/scene/windowEnvironment";
import { SettingsButton, SettingsSelect } from "../primitives/settingsPrimitives";

const qualityLabels: Record<WindowSettings["windowQuality"], string> = {
    auto: "自動（端末に合わせる）",
    rich: "見た目重視",
    light: "軽さ重視",
    still: "静止（動きを止める）",
};
const weatherLabels: Record<WindowWeather, string> = {
    sunny: "晴れ",
    cloudy: "曇り",
    rain: "雨",
    snow: "雪",
};

/** 窓辺を選んだときだけ表示する。おまかせの抽選結果も選択中の天候として保存する。 */
export function WindowEnvironmentFields({
    settings,
    apply,
}: {
    settings: WindowSettings;
    apply: ApplySettingsFn;
}) {
    const id = useId();
    return (
        <>
            <div className="windowSettingsPreview">
                <WindowBackdrop settings={settings} />
            </div>
            {(["windowMonth", "windowHour"] as const).map((key) => {
                const month = key === "windowMonth";
                return (
                    <div key={key} className="settingsPrimitiveFieldStack">
                        <label htmlFor={id + key}>{month ? "季節（月）" : "時刻"}</label>
                        <SettingsSelect
                            id={id + key}
                            value={settings[key]}
                            onChange={(event) => {
                                const value = event.currentTarget.value;
                                apply({ [key]: value === "live" ? "live" : Number(value) });
                            }}
                        >
                            <option value="live">
                                {month ? "リアルタイム（今月）" : "リアルタイム（現在時刻）"}
                            </option>
                            {Array.from({ length: month ? 12 : 24 }, (_, i) =>
                                month ? i + 1 : i,
                            ).map((value) => (
                                <option key={value} value={value}>
                                    {value}
                                    {month ? "月" : "時"}
                                </option>
                            ))}
                        </SettingsSelect>
                    </div>
                );
            })}
            <div className="settingsPrimitiveFieldStack">
                <label htmlFor={`${id}weather`}>天候</label>
                <SettingsSelect
                    id={`${id}weather`}
                    value={settings.windowWeather}
                    onChange={(event) => {
                        const weather = windowWeatherTypes.find(
                            (item) => item === event.currentTarget.value,
                        );
                        if (weather) apply({ windowWeather: weather });
                    }}
                >
                    {windowWeatherTypes.map((weather) => (
                        <option key={weather} value={weather}>
                            {weatherLabels[weather]}
                        </option>
                    ))}
                </SettingsSelect>
                <SettingsButton
                    type="button"
                    onClick={() => {
                        const choices = windowWeatherTypes.filter(
                            (weather) => weather !== settings.windowWeather,
                        );
                        apply({
                            windowWeather: choices[Math.floor(Math.random() * choices.length)],
                        });
                    }}
                >
                    天候をおまかせ
                </SettingsButton>
            </div>
            <div className="settingsPrimitiveFieldStack">
                <label htmlFor={`${id}quality`}>窓辺の描画品質</label>
                <SettingsSelect
                    id={`${id}quality`}
                    value={settings.windowQuality}
                    onChange={(event) => {
                        const mode = windowQualityModes.find(
                            (value) => value === event.currentTarget.value,
                        );
                        if (mode) apply({ windowQuality: mode });
                    }}
                >
                    {windowQualityModes.map((mode) => (
                        <option key={mode} value={mode}>
                            {qualityLabels[mode]}
                        </option>
                    ))}
                </SettingsSelect>
            </div>
        </>
    );
}
