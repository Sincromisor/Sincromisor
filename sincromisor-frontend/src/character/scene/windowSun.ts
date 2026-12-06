/** 北緯35度の南向きの窓。時刻は12時に南中する太陽時として扱う。 */
const radians = Math.PI / 180;
const latitude = 35 * radians;
const middleOfMonth = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349];

/** 低い日差し、午後の原画、高い日差しに対応する室内素材。 */
export type WindowSunPlate = "low" | "middle" | "high";

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** 各月15日の太陽赤緯を近似し、窓から見た太陽の方向と明るさを求める。 */
export function windowSun(month: number, hour: number) {
    const declination =
        23.44 * radians * Math.sin((2 * Math.PI * (middleOfMonth[month - 1] - 81)) / 365);
    // 地平線を横切る時角から、その月の日の出・日没を同じ太陽時で求める。
    const halfDayMinutes = (Math.acos(-Math.tan(latitude) * Math.tan(declination)) / radians) * 4;
    const hourAngle = (hour - 12) * 15 * radians;
    const meridian = Math.cos(declination) * Math.cos(hourAngle);
    const east = -Math.cos(declination) * Math.sin(hourAngle);
    const south = Math.sin(latitude) * meridian - Math.cos(latitude) * Math.sin(declination);
    const up = Math.cos(latitude) * meridian + Math.sin(latitude) * Math.sin(declination);
    const altitude = Math.asin(up) / radians;
    // 窓の背後に太陽が回っても空は明るい。薄明は地平線の下6度から始める。
    const daylight = unit((altitude + 6) / 21);
    const incidence = unit(up / 0.2) * unit(south / 0.16);
    // 絵の壁に沿った横方向への投影。午後は右の棚へ、午前は窓側へ日だまりが寄る。
    const projectedAngle = Math.atan2(up, Math.max(0.01, south - 0.7 * east)) / radians;
    return {
        east,
        south,
        up,
        altitude,
        sunrise: 720 - halfDayMinutes,
        sunset: 720 + halfDayMinutes,
        daylight,
        incidence,
        plates: sunPlates(projectedAngle),
    };
}

/** 描かれた光の角度をはさむ2枚と混合比を選ぶ。軽量表示は近い側の1枚を使う。 */
function sunPlates(angle: number) {
    const middle = 48;
    const low: WindowSunPlate = angle < middle ? "low" : "middle";
    const high: WindowSunPlate = angle < middle ? "middle" : "high";
    const mix =
        angle < middle
            ? unit((angle - 32) / (middle - 32))
            : unit((angle - middle) / (74 - middle));
    const nearest = mix < 0.5 ? low : high;
    return {
        base: mix === 1 ? high : low,
        overlay: mix > 0 && mix < 1 ? high : undefined,
        mix,
        nearest,
    };
}
