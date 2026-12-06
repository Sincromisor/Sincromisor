import type { ConversationLighting } from "./conversationScenes";
import type { DayPhase } from "./packages/scenePackage";
import { windowMinuteOfDay } from "./windowClock";
import { mixColor, windowDayCycle } from "./windowDayCycle";
import { windowSun } from "./windowSun";

/** 窓辺の保存値。月と時刻は別々に端末の時計へ追従できる。 */
export type WindowSettings = {
    windowMonth: number | "live";
    windowHour: number | "live";
    windowWeather: WindowWeather;
    windowQuality: (typeof windowQualityModes)[number];
};

/** 自動判定・手動指定を区別して保存する窓辺の描画品質。 */
export const windowQualityModes = ["auto", "rich", "light", "still"] as const;

/** 設定欄と保存形式で共用する天候の識別子。 */
export const windowWeatherTypes = ["sunny", "cloudy", "rain", "snow"] as const;
export type WindowWeather = (typeof windowWeatherTypes)[number];

const WEATHER_LIGHT = {
    sunny: { sun: 1, beam: 1, saturation: 1.04 },
    cloudy: { sun: 0.48, beam: 0.08, saturation: 0.72 },
    rain: { sun: 0.28, beam: 0, saturation: 0.52 },
    snow: { sun: 0.57, beam: 0.04, saturation: 0.36 },
} as const;

/**
 * 月・時刻・天候から背景（画像や将来のシェーダー）と人物照明が共有する環境値を求める。
 * 時計の参照も乱数の生成も行わない純粋な計算として保つ。
 */
export function resolveWindowEnvironment(
    settings: Omit<WindowSettings, "windowQuality">,
    localTime: Date,
    phases?: readonly DayPhase[],
) {
    const month = settings.windowMonth === "live" ? localTime.getMonth() + 1 : settings.windowMonth;
    const minute =
        settings.windowHour === "live" ? windowMinuteOfDay(localTime) : settings.windowHour * 60;
    const hour = minute / 60;
    const weather = settings.windowWeather;
    const { sun, saturation, beam } = WEATHER_LIGHT[weather];
    const sunPosition = windowSun(month, hour);
    const { east, south, up, daylight, incidence } = sunPosition;
    const cycle = windowDayCycle(minute, sunPosition, phases);
    const direct = incidence * beam;
    // 窓の南方向を画面左やや手前に合わせる。夜や曇天では正面寄りの室内光で顔を照らす。
    const fill = 1 - direct;
    const lighting: ConversationLighting = {
        keyColor: mixColor(0xe5e5eb, cycle.key, sun),
        keyIntensity:
            0.8 + 0.15 * cycle.brightness + daylight * 0.36 + direct * 0.84 + cycle.lamp * 0.18,
        direction: [
            (-0.94 * south - 0.342 * east) * direct - 0.45 * fill,
            up * direct + 0.6 * fill,
            (0.342 * south - 0.94 * east) * direct + 0.85 * fill,
        ],
        ambientColor: mixColor(
            weather === "sunny" ? 0xffeee1 : 0xd4e3f5,
            cycle.sky,
            cycle.tint * sun,
        ),
        ambientIntensity:
            0.48 + cycle.brightness * 0.17 + cycle.lamp * 0.22 + daylight * (1 - sun * 0.46),
    };
    return {
        month,
        hour,
        weather,
        sun,
        saturation,
        daylight,
        sunPosition,
        cycle,
        direct,
        lighting,
    };
}

/** 描画側と3D照明に渡す確定済みの景色・太陽・照明パラメータ。 */
export type WindowEnvironment = ReturnType<typeof resolveWindowEnvironment>;
