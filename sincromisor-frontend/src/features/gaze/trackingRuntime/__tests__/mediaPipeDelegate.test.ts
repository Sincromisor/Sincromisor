import { describe, expect, it, vi } from "vitest";
import {
    MediaPipeModelSlot,
    normalizeMediaPipeDelegatePreference,
    resolveMediaPipeDelegate,
} from "../mediaPipeDelegate";

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

describe("mediaPipeDelegate", () => {
    it("autoはFirefoxのみCPU、ChromeやEdgeではGPUを返す", () => {
        expect(
            resolveMediaPipeDelegate(
                "auto",
                "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
            ),
        ).toBe("CPU");
        expect(
            resolveMediaPipeDelegate(
                "auto",
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            ),
        ).toBe("GPU");
    });

    it("cpu・gpuの明示指定はUser-Agentにかかわらず優先される", () => {
        const chromeUa =
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
        const firefoxUa = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";

        expect(resolveMediaPipeDelegate("cpu", chromeUa)).toBe("CPU");
        expect(resolveMediaPipeDelegate("gpu", firefoxUa)).toBe("GPU");
    });

    it("未知の委譲先設定はautoへ正規化する", () => {
        expect(normalizeMediaPipeDelegatePreference("auto")).toBe("auto");
        expect(normalizeMediaPipeDelegatePreference("cpu")).toBe("cpu");
        expect(normalizeMediaPipeDelegatePreference("gpu")).toBe("gpu");
        expect(normalizeMediaPipeDelegatePreference("CPU")).toBe("auto");
        expect(normalizeMediaPipeDelegatePreference("webgl")).toBe("auto");
        expect(normalizeMediaPipeDelegatePreference(undefined)).toBe("auto");
    });

    it("MediaPipeModelSlotは並行初期化やdispose競合で後着した旧世代モデルを即closeして破棄する", async () => {
        const gpuGate = deferred<{ id: string; close: () => void }>();
        const cpuGate = deferred<{ id: string; close: () => void }>();
        const closeGpu = vi.fn();
        const closeCpu = vi.fn();
        const slot = new MediaPipeModelSlot<{ id: string; close: () => void }>();

        // GPU 初期化の完了前に CPU へ切り替えた場合、後着した GPU は破棄され CPU が採用される。
        const gpuInit = slot.init("gpu", () => gpuGate.promise);
        const cpuInit = slot.init("cpu", () => cpuGate.promise);

        cpuGate.resolve({ id: "cpu", close: closeCpu });
        await cpuInit;
        gpuGate.resolve({ id: "gpu", close: closeGpu });
        await gpuInit;

        expect(closeGpu).toHaveBeenCalledTimes(1);
        expect(closeCpu).not.toHaveBeenCalled();
        expect(slot.current?.id).toBe("cpu");
        expect(slot.isLoaded("cpu")).toBe(true);
        expect(slot.isLoaded("gpu")).toBe(false);

        // 初期化途中に dispose されたモデルも完了時に即 close される。
        const lateGate = deferred<{ id: string; close: () => void }>();
        const closeLate = vi.fn();
        const lateInit = slot.init("gpu", () => lateGate.promise);
        expect(closeCpu).toHaveBeenCalledTimes(1);
        slot.dispose();
        lateGate.resolve({ id: "late", close: closeLate });
        await lateInit;

        expect(closeLate).toHaveBeenCalledTimes(1);
        expect(slot.current).toBeUndefined();
        expect(slot.isLoaded()).toBe(false);
    });

    it("SincroFaceTrackerは委譲先変更時に既存FaceLandmarkerをcloseして再生成する", async () => {
        const closeFirst = vi.fn();
        const closeSecond = vi.fn();
        const createdDelegates: string[] = [];

        vi.resetModules();
        vi.doMock("../../faceTracking/sincroFaceLandmarkerRuntime", async (importOriginal) => {
            const actual =
                await importOriginal<
                    typeof import("../../faceTracking/sincroFaceLandmarkerRuntime")
                >();
            return {
                ...actual,
                createSincroFaceLandmarker: vi.fn(async (delegate: string) => {
                    createdDelegates.push(delegate);
                    return {
                        detectForVideo: vi.fn(),
                        close: createdDelegates.length === 1 ? closeFirst : closeSecond,
                    };
                }),
            };
        });

        const { SincroFaceTracker } = await import("../../faceTracking/sincroFaceTracker");
        const tracker = new SincroFaceTracker();
        await tracker.initVision("gpu");
        await tracker.initVision("gpu");
        expect(createdDelegates).toEqual(["GPU"]);
        expect(closeFirst).not.toHaveBeenCalled();

        await tracker.initVision("cpu");
        expect(createdDelegates).toEqual(["GPU", "CPU"]);
        expect(closeFirst).toHaveBeenCalledTimes(1);

        tracker.dispose();
        expect(closeSecond).toHaveBeenCalledTimes(1);
        vi.doUnmock("../../faceTracking/sincroFaceLandmarkerRuntime");
    });
});
