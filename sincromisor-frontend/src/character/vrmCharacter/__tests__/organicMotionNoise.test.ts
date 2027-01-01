import { describe, expect, it } from "vitest";
import { fbmNoise1D, gradientNoise1D, sampleMotionNoise } from "../organicMotionNoise";

describe("organicMotionNoise", () => {
    it("同一入力で常に同じ値を返す決定論的なノイズである", () => {
        for (const x of [-12.34, -0.5, 0, 1.25, 42.8]) {
            expect(gradientNoise1D(x, 7)).toBe(gradientNoise1D(x, 7));
            expect(fbmNoise1D(x, { seed: 7, octaves: 4 })).toBe(
                fbmNoise1D(x, { seed: 7, octaves: 4 }),
            );
            expect(sampleMotionNoise(x, 0.2, 3)).toBe(sampleMotionNoise(x, 0.2, 3));
        }
    });

    it("負の座標や多オクターブを含めて値域 [-1, 1] に収まる", () => {
        for (let i = -200; i <= 200; i += 1) {
            const x = i * 0.13;
            const single = gradientNoise1D(x, 19);
            const multi = fbmNoise1D(x, { seed: 19, octaves: 5, lacunarity: 2.1, gain: 0.5 });
            expect(single).toBeGreaterThanOrEqual(-1);
            expect(single).toBeLessThanOrEqual(1);
            expect(multi).toBeGreaterThanOrEqual(-1);
            expect(multi).toBeLessThanOrEqual(1);
        }
    });

    it("格子点境界を含めて滑らかに連続する", () => {
        let previous = gradientNoise1D(-3, 5);
        for (let i = 1; i <= 600; i += 1) {
            const x = -3 + i * 0.01;
            const current = gradientNoise1D(x, 5);
            expect(Math.abs(current - previous)).toBeLessThan(0.05);
            previous = current;
        }
    });

    it("固定周期を持たず、チャンネルごとに異なる波形を返す", () => {
        const samples = [0, 4.2, 8.4, 12.6, 16.8].map((t) => sampleMotionNoise(t, 0.18, 11));
        expect(new Set(samples.map((value) => value.toFixed(6))).size).toBe(samples.length);

        const chA = sampleMotionNoise(3.5, 0.2, 11);
        const chB = sampleMotionNoise(3.5, 0.2, 23);
        expect(chA).not.toBe(chB);
    });

    it("非有限値を安全に 0 として扱う", () => {
        expect(gradientNoise1D(Number.NaN)).toBe(0);
        expect(gradientNoise1D(Number.POSITIVE_INFINITY)).toBe(0);
        expect(gradientNoise1D(1.5, Number.NaN)).toBe(0);
        expect(fbmNoise1D(Number.NEGATIVE_INFINITY)).toBe(0);
        expect(sampleMotionNoise(Number.NaN, 0.2, 1)).toBe(0);
        expect(sampleMotionNoise(1, Number.POSITIVE_INFINITY, 1)).toBe(0);
    });
});
