import { type CSSProperties, useSyncExternalStore } from "react";
import type { WindowArt } from "../../character/scene/packages/scenePackage";
import type { SceneAssets } from "../../character/scene/packages/sceneRegistry";
import { subscribeWindowClock, windowClockStart } from "../../character/scene/windowClock";
import {
    resolveWindowEnvironment,
    type WindowSettings,
} from "../../character/scene/windowEnvironment";
import { windowRoomPaint, windowSkyPaint } from "../../character/scene/windowPaint";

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
        live ? windowClockStart : fixedClock,
        fixedClock,
    );
    const env = resolveWindowEnvironment(settings, new Date(time), art.timeline);
    const { daylight, sun, cycle } = env;
    const room = windowRoomPaint(art, env);
    const sky = windowSkyPaint(env);
    const precipitation =
        env.weather === "rain" ? art.rain : env.weather === "snow" ? art.snow : undefined;
    const image = (path: string) => `url("${assets.url(path)}")`;
    const style: CSSProperties & Record<`--window-${string}`, string | number> = {
        "--window-room": room.opacity >= 1 && room.base ? "none" : image(art.room.rich),
        "--window-lite-room": image(room.light),
        "--window-sun-base": room.base ? image(room.base) : "none",
        "--window-sun-overlay": room.overlay ? image(room.overlay) : "none",
        "--window-sun-mix": room.mix,
        "--window-direct": room.opacity,
        "--window-sky": sky ? image(sky.base) : "none",
        "--window-sky-lite": sky ? image(sky.near) : "none",
        "--window-view": image(art.months[env.month - 1]),
        "--window-precipitation": precipitation ? image(precipitation) : "none",
        "--window-aspect": art.aspect,
        "--window-art-width": `${art.aspect * 100}cqh`,
        "--window-anchor": `${art.anchor * 100}%`,
        "--window-inset": art.inset.map((x) => `${x * 100}%`).join(" "),
        "--window-outdoor-filter": `saturate(${env.saturation}) brightness(${0.19 + daylight * (0.57 + 0.33 * sun) + cycle.tint * sun * 0.25})`,
        "--window-room-brightness": cycle.brightness,
        "--window-glass-light": 0.28 + 0.72 * daylight,
        "--window-lamp": cycle.lamp,
        "--window-tint": `rgb(${cycle.sky >> 16} ${(cycle.sky >> 8) & 255} ${cycle.sky & 255} / ${cycle.tint * sun})`,
        "--window-room-tint": `rgb(${cycle.sky >> 16} ${(cycle.sky >> 8) & 255} ${cycle.sky & 255} / ${cycle.tint * sun * 0.24})`,
    };
    return (
        <div className="windowBackdrop" style={style} aria-hidden="true">
            <div
                className="windowBackdropArt"
                data-weather={env.weather}
                data-quality={settings.windowQuality}
            >
                <div className="windowBackdropView">
                    {sky && (
                        <div className="windowBackdropSky" style={{ opacity: sky.opacity }}>
                            {sky.overlay && (
                                <div
                                    style={{
                                        backgroundImage: image(sky.overlay),
                                        opacity: sky.mix,
                                    }}
                                />
                            )}
                        </div>
                    )}
                    {precipitation && <div className="windowPrecipitation" />}
                </div>
                {room.opacity > 0 && room.base && <div className="windowSunlight" />}
            </div>
        </div>
    );
}
