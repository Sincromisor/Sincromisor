import type { VRM } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import { BoxGeometry, Group, Mesh } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebGpuVrmRenderer } from "../../scene/vrmRendererBackend";
import { captureVrmFace, PORTRAIT_SIZE } from "../vrmFacePortrait";

vi.mock("../../scene/vrmRendererBackend", () => ({
    createWebGpuVrmRenderer: vi.fn(),
}));

afterEach(() => {
    vi.restoreAllMocks();
});

function createNodeVrmStub() {
    const scene = new Group();
    const material = new MToonNodeMaterial({ name: "Face_00_SKIN" });
    scene.add(new Mesh(new BoxGeometry(0.4, 1.6, 0.3), material));
    const normalizedPose = { hips: { rotation: [0, 0, 0, 1] } };
    const rawPose = { hips: { rotation: [0, 0, 0, 1] } };
    const setNormalizedPose = vi.fn();
    const setRawPose = vi.fn();
    const humanoid = {
        getNormalizedBoneNode: () => undefined,
        getNormalizedPose: vi.fn(() => normalizedPose),
        getRawPose: vi.fn(() => rawPose),
        setNormalizedPose,
        setRawPose,
        update: vi.fn(),
    };
    // reason: 撮影時の姿勢復元と一時描画器の解放だけを検証する最小VRMスタブ。
    const vrm = { scene, materials: [material], humanoid } as unknown as VRM;
    return { vrm, scene, normalizedPose, rawPose, setNormalizedPose, setRawPose };
}

describe("captureVrmFace (MToonNodeMaterial)", () => {
    it("MToonNodeMaterial モデルの撮影に portrait 用の共通 WebGPURenderer を使い、姿勢と所属を復元して dispose する", async () => {
        const dispose = vi.fn();
        const compileAsync = vi.fn(async () => {});
        const render = vi.fn();
        const fakeBlob = new Blob(["png"], { type: "image/png" });
        const domElement = {
            toBlob: vi.fn((cb: (blob: Blob | null) => void) => cb(fakeBlob)),
        };
        vi.mocked(createWebGpuVrmRenderer).mockResolvedValueOnce({
            // reason: 撮影経路の呼び出し順序と解放だけを検証する最小レンダラースタブ。
            renderer: { domElement, compileAsync, render, dispose } as unknown as Awaited<
                ReturnType<typeof createWebGpuVrmRenderer>
            >["renderer"],
            selection: { forceWebGL: true, reason: "portrait" },
            actualBackend: "webgl2",
        });

        const { vrm, scene, normalizedPose, rawPose, setNormalizedPose, setRawPose } =
            createNodeVrmStub();
        const blob = await captureVrmFace(vrm);

        expect(blob).toBe(fakeBlob);
        expect(createWebGpuVrmRenderer).toHaveBeenCalledWith({
            page: "portrait",
            width: PORTRAIT_SIZE,
            height: PORTRAIT_SIZE,
            pixelRatio: 1,
            updateStyle: false,
        });
        expect(compileAsync).toHaveBeenCalledOnce();
        expect(render).toHaveBeenCalledOnce();
        expect(scene.parent).toBeNull();
        expect(setNormalizedPose).toHaveBeenCalledWith(normalizedPose);
        expect(setRawPose).toHaveBeenCalledWith(rawPose);
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("撮影失敗時も元の姿勢と未所属状態を復元し、一時描画器を解放する", async () => {
        const dispose = vi.fn();
        vi.mocked(createWebGpuVrmRenderer).mockResolvedValueOnce({
            // reason: 描画失敗時の後始末を検証する最小レンダラースタブ。
            renderer: {
                domElement: { toBlob: vi.fn() },
                compileAsync: vi.fn(async () => {
                    throw new Error("compile failed");
                }),
                render: vi.fn(),
                dispose,
            } as unknown as Awaited<ReturnType<typeof createWebGpuVrmRenderer>>["renderer"],
            selection: { forceWebGL: true, reason: "portrait" },
            actualBackend: "webgl2",
        });

        const { vrm, scene, normalizedPose, rawPose, setNormalizedPose, setRawPose } =
            createNodeVrmStub();
        await expect(captureVrmFace(vrm)).rejects.toThrow("compile failed");
        expect(scene.parent).toBeNull();
        expect(setNormalizedPose).toHaveBeenCalledWith(normalizedPose);
        expect(setRawPose).toHaveBeenCalledWith(rawPose);
        expect(dispose).toHaveBeenCalledOnce();
    });
});
