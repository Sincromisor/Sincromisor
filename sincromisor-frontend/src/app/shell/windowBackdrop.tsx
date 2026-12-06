import { type CSSProperties, useSyncExternalStore } from "react";
import type { WindowArt } from "../../character/scene/packages/scenePackage";
import type { SceneAssets } from "../../character/scene/packages/sceneRegistry";
import { localHourStart, subscribeWindowClock } from "../../character/scene/windowClock";
import {
    resolveWindowEnvironment,
    type WindowSettings,
} from "../../character/scene/windowEnvironment";

const fixedClock = () => 0;
const skipClock = () => () => {};

/** 原画の窓の奥に季節の景色と降水を重ねる。プレビューも本画面と同じ切り抜き・光を使う。 */
export function WindowBackdrop({
    settings,
    art,
    assets,
}: {
    settings: WindowSettings;
    art: WindowArt;
    assets: SceneAssets;
}) {
    const live = settings.windowMonth === "live" || settings.windowHour === "live";
    const time = useSyncExternalStore(
        live ? subscribeWindowClock : skipClock,
        live ? localHourStart : fixedClock,
        fixedClock,
    );
    const env = resolveWindowEnvironment(settings, new Date(time));
    const { daylight, dusk, sun, direct, plates } = env;
    const image = (path: string) => `url("${assets.url(path)}")`;
    const style: CSSProperties & Record<`--window-${string}`, string | number> = {
        "--window-room": direct === 1 ? "none" : image(art.room.rich),
        "--window-lite-room": image((direct >= 0.45 ? art[plates.nearest] : art.room).light),
        "--window-sun-base": image(art[plates.base].rich),
        "--window-sun-overlay": plates.overlay ? image(art[plates.overlay].rich) : "none",
        "--window-sun-mix": plates.mix,
        "--window-direct": direct,
        "--window-view": image(art.months[env.month - 1]),
        "--window-precipitation":
            env.weather === "rain" || env.weather === "snow" ? image(art[env.weather]) : "none",
        "--window-aspect": art.aspect,
        "--window-art-width": `${art.aspect * 100}cqh`,
        "--window-anchor": `${art.anchor * 100}%`,
        "--window-inset": art.inset.map((x) => `${x * 100}%`).join(" "),
        "--window-outdoor-filter": `saturate(${env.saturation}) brightness(${0.19 + daylight * (0.57 + 0.33 * sun) + dusk * 0.17})`,
        "--window-room-brightness": 0.55 + 0.45 * daylight,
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
            >
                <div className="windowBackdropView">
                    {(env.weather === "rain" || env.weather === "snow") && (
                        <div className="windowPrecipitation" />
                    )}
                </div>
                {direct > 0 && <div className="windowSunlight" />}
            </div>
        </div>
    );
}
