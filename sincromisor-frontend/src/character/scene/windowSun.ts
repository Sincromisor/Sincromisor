/** 北緯35度の南向きの窓。時刻は12時に南中する太陽時として扱う。 */
const RADIANS = Math.PI / 180;
const LATITUDE = 35 * RADIANS;
const MIDDLE_OF_MONTH = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349] as const;

const unit = (value: number) => Math.min(1, Math.max(0, value));

/**
 * 各月15日の太陽赤緯を近似し、窓から見た太陽の方向・高度・薄明・入射角を求める。
 * 画像素材や描画方式には依存せず、画像合成層・3D照明・将来のシェーダーが共通で利用する。
 */
export function windowSun(month: number, hour: number) {
    const declination =
        23.44 * RADIANS * Math.sin((2 * Math.PI * (MIDDLE_OF_MONTH[month - 1] - 81)) / 365);
    // 地平線を横切る時角から、その月の日の出・日没を同じ太陽時で求める。
    const halfDayMinutes = (Math.acos(-Math.tan(LATITUDE) * Math.tan(declination)) / RADIANS) * 4;
    const hourAngle = (hour - 12) * 15 * RADIANS;
    const meridian = Math.cos(declination) * Math.cos(hourAngle);
    const east = -Math.cos(declination) * Math.sin(hourAngle);
    const south = Math.sin(LATITUDE) * meridian - Math.cos(LATITUDE) * Math.sin(declination);
    const up = Math.cos(LATITUDE) * meridian + Math.sin(LATITUDE) * Math.sin(declination);
    const altitude = Math.asin(up) / RADIANS;
    // 窓の背後に太陽が回っても空は明るい。薄明は地平線の下6度から始める。
    const daylight = unit((altitude + 6) / 21);
    const incidence = unit(up / 0.2) * unit(south / 0.16);
    // 部屋の壁に沿った横方向への投影角（度）。午後は右奥へ、午前は窓側へ日だまりが寄る。
    const projectedAngle = Math.atan2(up, Math.max(0.01, south - 0.7 * east)) / RADIANS;
    return {
        east,
        south,
        up,
        altitude,
        projectedAngle,
        sunrise: 720 - halfDayMinutes,
        sunset: 720 + halfDayMinutes,
        daylight,
        incidence,
    };
}

/** 太陽幾何の計算結果。 */
export type WindowSunPosition = ReturnType<typeof windowSun>;
