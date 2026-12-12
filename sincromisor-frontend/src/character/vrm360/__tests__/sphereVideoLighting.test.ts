import { Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { VRMLight } from "../../scene/vrmLight";
import { SphereVideo } from "../sphereVideo";

function createTestSphereVideo(currentTimeRef: { value: number }): SphereVideo {
    const instance: SphereVideo = Object.create(SphereVideo.prototype);
    const cachedLightPosition = new Vector3(0, 0, 0);
    Object.assign(instance, {
        videoElement: {
            get currentTime() {
                return currentTimeRef.value;
            },
        },
        cachedLightPosition,
        cachedLightingUpdate: {
            position: cachedLightPosition,
            intensity: 1.0,
            changed: false,
        },
        cachedLightingFrameNo: undefined,
        hasLoadedLighting: false,
        initialDefaultEmitted: false,
        videoInfo: {
            fps: 30,
            totalFrames: 3,
            totalDuration: 0.1,
            frameInfo: [
                { frameID: 0, x: 0, y: 0, lon: 180, lat: 0, brightness: 255 },
                { frameID: 1, x: 0, y: 0, lon: 270, lat: 30, brightness: 127.5 },
                { frameID: 2, x: 0, y: 0, lon: 180, lat: 45, brightness: 51 },
            ],
        },
    });
    return instance;
}

it("同じ動画フレームの連続描画では照明更新をスキップし、フレーム変化時のみ更新する", () => {
    const time = { value: 0 };
    const sphereVideo = createTestSphereVideo(time);
    const light = new VRMLight();
    const setPosSpy = vi.spyOn(light, "setPotision");
    const setIntSpy = vi.spyOn(light, "setIntensity");

    const applyUpdate = () => {
        const update = sphereVideo.getLightingUpdate();
        if (!update.changed) return update;
        light.setPotision(update.position);
        light.setIntensity(update.intensity);
        return update;
    };

    const first = applyUpdate();
    expect(first.changed).toBe(true);
    expect(first.intensity).toBeCloseTo(1.0, 5);
    expect(setPosSpy).toHaveBeenCalledTimes(1);
    expect(setIntSpy).toHaveBeenCalledTimes(1);

    // 同一動画フレーム内（120Hz相当の連続描画）では照明の再計算・過剰平滑化を行わない。
    time.value = 0.01;
    const same1 = applyUpdate();
    time.value = 0.02;
    const same2 = applyUpdate();
    expect(same1.changed).toBe(false);
    expect(same2.changed).toBe(false);
    expect(same1.position).toBe(first.position);
    expect(setPosSpy).toHaveBeenCalledTimes(1);
    expect(setIntSpy).toHaveBeenCalledTimes(1);

    // 次の動画フレームへ進むと更新される。
    time.value = 1 / 30 + 0.005;
    const second = applyUpdate();
    expect(second.changed).toBe(true);
    expect(second.intensity).toBeCloseTo(0.5, 5);
    expect(second.position).toBe(first.position);
    expect(setPosSpy).toHaveBeenCalledTimes(2);
    expect(setIntSpy).toHaveBeenCalledTimes(2);
});
