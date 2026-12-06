import { type CSSProperties, useSyncExternalStore } from "react";
import { localHourStart, subscribeWindowClock } from "../../character/scene/windowClock";
import {
    resolveWindowEnvironment,
    type WindowSettings,
} from "../../character/scene/windowEnvironment";

const fixedClock = () => 0;
const skipClock = () => () => {};

/** 原画の窓の奥に季節の景色と降水を重ねる。プレビューも本画面と同じ切り抜き・光を使う。 */
export function WindowBackdrop({ settings }: { settings: WindowSettings }) {
    const live = settings.windowMonth === "live" || settings.windowHour === "live";
    const time = useSyncExternalStore(
        live ? subscribeWindowClock : skipClock,
        live ? localHourStart : fixedClock,
        fixedClock,
    );
    const env = resolveWindowEnvironment(settings, new Date(time));
    const { daylight, dusk, sun } = env;
    // 晴天の昼は原画を直接描き、朝夕の中間の明るさだけ拡散光の室内と重ねる。
    const sunlight = env.weather === "sunny" ? daylight : 0;
    const style: CSSProperties & Record<`--window-${string}`, string | number> = {
        "--window-view": `url("/images/scenes/window-month-${String(env.month).padStart(2, "0")}.webp")`,
        "--window-outdoor-filter": `saturate(${env.saturation}) brightness(${0.19 + daylight * (0.57 + 0.33 * sun) + dusk * 0.17})`,
        "--window-room-brightness": 0.55 + 0.45 * daylight,
        "--window-daylight": daylight,
        "--window-glass-light": 0.28 + 0.72 * daylight,
        "--window-lamp": (1 - daylight) * 0.35,
        "--window-dusk": dusk * 0.52,
    };
    return (
        <div className="windowBackdrop" style={style} aria-hidden="true">
            <div
                className="windowBackdropArt"
                data-weather={env.weather}
                data-quality={settings.windowQuality}
                data-sunlit={sunlight === 1}
            >
                <div className="windowBackdropView">
                    {(env.weather === "rain" || env.weather === "snow") && (
                        <div className="windowPrecipitation" />
                    )}
                </div>
                {sunlight > 0 && sunlight < 1 && <div className="windowSunlight" />}
            </div>
        </div>
    );
}
