import { expect, test } from "@playwright/test";

test.use({ baseURL: "http://127.0.0.1:5173" });

test("キャンバスの交換前後でホイールとドラッグを一度だけ適用する", async ({ page }) => {
    await page.goto("/");
    const results = await page.evaluate(async () => {
        const path = "/character/lookingGlass/lookingGlassSessionInput.ts";
        const { bindLookingGlassInput } = await import(path);
        const config = {
            lkgCanvas: document.createElement("canvas"),
            targetDiam: 1,
            trackballX: 0,
            trackballY: 0,
            targetX: 0,
            targetY: 0,
            targetZ: 0,
        };
        // ライブラリは初回のキャンバスにのみ通常のリスナーを登録する。
        let vendorZooms = 0;
        config.lkgCanvas.addEventListener("wheel", () => vendorZooms++);
        const results = [];
        for (let session = 0; session < 2; session++) {
            const canvas = config.lkgCanvas;
            const release = bindLookingGlassInput(config);
            const zoom = () => canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
            zoom();
            canvas.dispatchEvent(new MouseEvent("mousemove", { buttons: 1, movementX: 10 }));
            canvas.dispatchEvent(new MouseEvent("mousemove", { buttons: 2, movementY: 10 }));
            results.push([config.targetDiam, config.trackballX, config.targetY, vendorZooms]);
            release();
            zoom();
            results.push([config.targetDiam, vendorZooms]);
            config.lkgCanvas = document.createElement("canvas");
        }
        return results;
    });
    expect(results[0][0]).toBeCloseTo(1.1);
    expect(results[0][1]).toBeCloseTo(-0.1);
    expect(results[0][2]).toBeCloseTo(0.011);
    expect(results[0][3]).toBe(0);
    expect(results[1]).toEqual([results[0][0], 1]);
    expect(results[2][0]).toBeCloseTo(1.21);
    expect(results[2][1]).toBeCloseTo(-0.2);
    expect(results[2][2]).toBeCloseTo(0.0231);
    expect(results[3]).toEqual([results[2][0], 1]);
});
