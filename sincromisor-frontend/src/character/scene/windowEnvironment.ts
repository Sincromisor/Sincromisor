import type { ConversationLighting } from "./conversationScenes";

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

/** 月別の景色と葉色。同じ季節の画像を再利用しながら開花・紅葉の色を移す。 */
const months = [
    { season: "winter", hue: -6 },
    { season: "winter", hue: 3 },
    { season: "spring", hue: -7 },
    { season: "spring", hue: 0 },
    { season: "summer", hue: -12 },
    { season: "summer", hue: -5 },
    { season: "summer", hue: 0 },
    { season: "summer", hue: -9 },
    { season: "autumn", hue: 18 },
    { season: "autumn", hue: 0 },
    { season: "autumn", hue: -10 },
    { season: "winter", hue: -12 },
] as const;

const weatherLight = {
    sunny: { sun: 1, saturation: 1.04 },
    cloudy: { sun: 0.48, saturation: 0.72 },
    rain: { sun: 0.28, saturation: 0.52 },
    snow: { sun: 0.57, saturation: 0.36 },
};

/** 月・時刻・天候から背景と人物が共有する光を求める。時計の参照も乱数の生成も行わない。 */
export function resolveWindowEnvironment(
    settings: Omit<WindowSettings, "windowQuality">,
    localTime: Date,
) {
    const month = settings.windowMonth === "live" ? localTime.getMonth() + 1 : settings.windowMonth;
    const hour = settings.windowHour === "live" ? localTime.getHours() : settings.windowHour;
    const { season, hue } = months[month - 1];
    const weather = settings.windowWeather;
    const { sun, saturation } = weatherLight[weather];
    // 北半球の四季を想定した演出。夏は朝夕の明るい時間を長くする。
    const halfDay = 6 + 1.3 * Math.cos(((month - 6) * Math.PI) / 6);
    const elevation = Math.cos(((hour - 12) * Math.PI) / 12) - Math.cos((halfDay * Math.PI) / 12);
    const daylight = Math.min(1, Math.max(0, elevation + 0.2));
    const dusk = Math.max(0, 1 - Math.abs(elevation) * 2.4) * sun;
    // 夜も室内灯が顔を照らす。曇天・降水時は直射光を弱めて環境光を増やす。
    const lighting: ConversationLighting = {
        keyColor: daylight < 0.2 ? 0xffdbaf : dusk > 0.3 ? 0xffc38d : 0xffead1,
        keyIntensity: 0.95 + daylight * sun,
        direction: [-3, 1.5 + daylight * 2, 2.2],
        ambientColor: weather === "sunny" ? 0xffeee1 : 0xd4e3f5,
        ambientIntensity: 0.65 + daylight * (1 - sun * 0.46),
    };
    return { month, hour, weather, season, hue, sun, saturation, daylight, dusk, lighting };
}
/** 描画側に渡す確定済みの景色と照明。 */
export type WindowEnvironment = ReturnType<typeof resolveWindowEnvironment>;
