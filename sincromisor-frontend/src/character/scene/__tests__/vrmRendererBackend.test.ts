import { SRGBColorSpace } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { frontendLogger } from "../../../shared/logging/appLogger";
import {
    createInitializedVrmRenderer,
    readVrmRendererForceWebGlOverride,
    resolveVrmRendererBackendSelection,
    type VrmWebGpuRendererLike,
} from "../vrmRendererBackend";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("vrmRendererBackend", () => {
    it("ページ種別・OBS判定・試験用明示指定に応じて forceWebGL を選択する", () => {
        vi.stubGlobal("window", {});
        expect(resolveVrmRendererBackendSelection({ page: "simple-vrm" })).toEqual({
            forceWebGL: false,
            reason: "auto",
        });
        expect(resolveVrmRendererBackendSelection({ page: "motion-debug" })).toEqual({
            forceWebGL: false,
            reason: "auto",
        });
        expect(resolveVrmRendererBackendSelection({ page: "looking-glass-vrm" })).toEqual({
            forceWebGL: true,
            reason: "xr-page",
        });
        expect(resolveVrmRendererBackendSelection({ page: "vrm360" })).toEqual({
            forceWebGL: true,
            reason: "xr-page",
        });
        expect(resolveVrmRendererBackendSelection({ page: "portrait" })).toEqual({
            forceWebGL: true,
            reason: "portrait",
        });

        // OBS 環境では通常画面でも初回から WebGL 2 固定にする。
        vi.stubGlobal("window", { obsstudio: {} });
        expect(resolveVrmRendererBackendSelection({ page: "simple-vrm" })).toEqual({
            forceWebGL: true,
            reason: "obs",
        });

        // 試験用の明示指定は既定や OBS 判定を上書きできる。
        expect(
            resolveVrmRendererBackendSelection({ page: "simple-vrm", forceWebGL: true }),
        ).toEqual({
            forceWebGL: true,
            reason: "override",
        });
        expect(
            resolveVrmRendererBackendSelection({ page: "looking-glass-vrm", forceWebGL: false }),
        ).toEqual({
            forceWebGL: false,
            reason: "override",
        });

        vi.stubGlobal("window", { location: { search: "?vrmForceWebGL=1" } });
        expect(readVrmRendererForceWebGlOverride()).toBe(true);
        vi.stubGlobal("window", { location: { search: "?vrmForceWebGL=0" } });
        expect(readVrmRendererForceWebGlOverride()).toBe(false);
        vi.stubGlobal("window", {
            __SINCRO_VRM_FORCE_WEBGL__: true,
            location: { search: "?vrmForceWebGL=0" },
        });
        expect(readVrmRendererForceWebGlOverride()).toBe(true);
        vi.stubGlobal("window", { location: { search: "" } });
        expect(readVrmRendererForceWebGlOverride()).toBeUndefined();
    });

    it("透過・AA・色空間・寸法・ピクセル比を維持し、自動選択から WebGL 2 へ自動移行した実方式を識別する", async () => {
        const infoSpy = vi.spyOn(frontendLogger, "info").mockImplementation(() => {});
        const setSize = vi.fn();
        const setPixelRatio = vi.fn();
        const dispose = vi.fn();
        const receivedParams: unknown[] = [];

        const result = await createInitializedVrmRenderer({
            page: "simple-vrm",
            isObs: false,
            width: 1280,
            height: 720,
            pixelRatio: 2,
            createRenderer: (params): VrmWebGpuRendererLike => {
                receivedParams.push(params);
                return {
                    outputColorSpace: "",
                    setSize,
                    setPixelRatio,
                    init: async () => {},
                    dispose,
                    backend: { isWebGLBackend: true },
                };
            },
        });

        expect(receivedParams).toEqual([{ alpha: true, antialias: true, forceWebGL: false }]);
        expect(result.selection).toEqual({ forceWebGL: false, reason: "auto" });
        expect(result.actualBackend).toBe("webgl2");
        expect(result.renderer.outputColorSpace).toBe(SRGBColorSpace);
        expect(setSize).toHaveBeenCalledWith(1280, 720, true);
        expect(setPixelRatio).toHaveBeenCalledWith(2);
        expect(dispose).not.toHaveBeenCalled();
        expect(infoSpy).toHaveBeenCalled();
    });

    it("WebGPU での初期化成功時は actualBackend を webgpu として返す", async () => {
        const result = await createInitializedVrmRenderer({
            page: "motion-debug",
            isObs: false,
            width: 640,
            height: 480,
            pixelRatio: 1,
            createRenderer: (): VrmWebGpuRendererLike => ({
                outputColorSpace: "",
                setSize: vi.fn(),
                setPixelRatio: vi.fn(),
                init: async () => {},
                dispose: vi.fn(),
                backend: { isWebGPUBackend: true },
            }),
        });
        expect(result.actualBackend).toBe("webgpu");
    });

    it("初期化失敗やバックエンド未識別時は dispose() で未採用資源を解放してエラーを返す", async () => {
        const disposeFailed = vi.fn();
        await expect(
            createInitializedVrmRenderer({
                page: "simple-vrm",
                isObs: false,
                width: 800,
                height: 600,
                pixelRatio: 1,
                createRenderer: (): VrmWebGpuRendererLike => ({
                    outputColorSpace: "",
                    setSize: vi.fn(),
                    setPixelRatio: vi.fn(),
                    init: async () => {
                        throw new Error("no backend available");
                    },
                    dispose: disposeFailed,
                }),
            }),
        ).rejects.toThrow("no backend available");
        expect(disposeFailed).toHaveBeenCalledOnce();

        const disposeUnknown = vi.fn();
        await expect(
            createInitializedVrmRenderer({
                page: "looking-glass-vrm",
                width: 800,
                height: 600,
                pixelRatio: 1,
                createRenderer: (): VrmWebGpuRendererLike => ({
                    outputColorSpace: "",
                    setSize: vi.fn(),
                    setPixelRatio: vi.fn(),
                    init: async () => {},
                    dispose: disposeUnknown,
                    backend: {},
                }),
            }),
        ).rejects.toThrow("known backend");
        expect(disposeUnknown).toHaveBeenCalledOnce();
    });
});
