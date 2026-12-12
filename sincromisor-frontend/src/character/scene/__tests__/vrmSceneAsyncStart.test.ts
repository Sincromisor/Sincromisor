import { Group } from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { frontendLogger } from "../../../shared/logging/appLogger";
import { VRMScene } from "../vrmScene";
import type { RenderableSceneRenderer } from "../vrmSceneRendererLifecycle";

const { loadRequests, mockDisconnect, mockObserve, mockCameraDispose } = vi.hoisted(() => ({
    loadRequests: [] as Array<{
        url: string;
        resolve: (gltf: GLTF) => void;
        reject: (err: Error) => void;
    }>,
    mockDisconnect: vi.fn(),
    mockObserve: vi.fn(),
    mockCameraDispose: vi.fn(),
}));

vi.mock("../../vrmCharacter/vrmModelLoader", () => ({
    loadVrmModel: vi.fn(
        (url: string) =>
            new Promise<GLTF>((resolve, reject) => {
                loadRequests.push({ url, resolve, reject });
            }),
    ),
}));

vi.mock("../../behavior/characterBehaviorState", () => ({
    CharacterBehaviorState: {
        getManager: () => ({
            motionClock: { evaluate: () => ({ series: 0 }) },
            update: () => ({
                nowMs: 0,
                talkMode: "chat",
                state: "idle",
                vad: { isSpeech: false },
                gaze: {},
                faceMotion: { trackingEnabled: false, detected: false, confidence: 0 },
                poseMotion: { trackingEnabled: false, detected: false, confidence: 0 },
                motionPolicy: { allowPoseRetarget: false, idleMotionScale: 1 },
            }),
            latestLiveInputTiming: () => undefined,
        }),
    },
}));

vi.mock("../../vrmCharacter/vrmModelRuntime", () => ({
    createVrmModelRuntime: vi.fn(({ vrm }) => ({
        vrm,
        sincroPoseRetargeter: {
            getAvatarMotionProfile: () => undefined,
            retarget: () => ({
                active: false,
                confidence: 0,
                degradedToFaceOnly: true,
                arms: {},
                upperBody: {},
                solverProbes: {},
            }),
            reset: () => {},
            setConfig: () => {},
        },
        poseComposer: {
            compose: () => ({
                schemaVersion: "sincro.vrm-pose-composer.v1",
                active: false,
                warnings: [],
                layers: [],
                ownedBones: [],
                finalPose: {},
            }),
            reset: () => {},
        },
    })),
}));

vi.mock("../vrmCamera", () => ({
    VRMCamera: class {
        camera = {};
        updateAspect = vi.fn();
        setPitchCompensationDeg = vi.fn();
        setViewPose = vi.fn();
        refreshInteractionBindings = vi.fn();
        dispose = mockCameraDispose;
    },
}));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createFakeDomRoot() {
    const children: unknown[] = [];
    const root = {
        clientWidth: 800,
        clientHeight: 600,
        appendChild: vi.fn((node: { parentElement?: unknown }) => {
            node.parentElement = root;
            children.push(node);
            return node;
        }),
        removeChild: vi.fn((node: { parentElement?: unknown }) => {
            const index = children.indexOf(node);
            if (index >= 0) children.splice(index, 1);
            node.parentElement = undefined;
            return node;
        }),
        children,
    };
    // reason: jsdom なしで DOM 要素の追加・削除を検証する最小スタブ。
    return root as unknown as HTMLDivElement & { children: unknown[] };
}

function createFakeGltf(): GLTF {
    const scene = new Group();
    // reason: 非同期初期化の順序検証に使う最小 GLTF スタブ。
    return {
        scene,
        userData: {
            vrm: {
                scene,
                humanoid: { getNormalizedBoneNode: () => undefined },
                meta: { metaVersion: "1" },
                update: vi.fn(),
            },
        },
    } as unknown as GLTF;
}

function createFakeRenderer(loopDeferred?: ReturnType<typeof deferred<void>>) {
    let registeredCallback: ((time: number) => void) | null = null;
    const domElement = {
        parentElement: undefined as unknown,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        style: { display: "" },
    };
    const render = vi.fn();
    const dispose = vi.fn();
    const setAnimationLoop = vi.fn((callback: ((time: number) => void) | null) => {
        registeredCallback = callback;
        if (callback !== null && loopDeferred) {
            return loopDeferred.promise;
        }
        return undefined;
    });
    const renderer: RenderableSceneRenderer = {
        // reason: canvas のイベント登録・親参照のみを検証する最小スタブ。
        domElement: domElement as unknown as HTMLCanvasElement,
        xr: { enabled: false },
        shadowMap: { enabled: false },
        outputColorSpace: "srgb",
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop,
        render,
        dispose,
        backend: { isWebGPUBackend: true },
        isWebGPURenderer: true,
    };
    return {
        renderer,
        render,
        dispose,
        setAnimationLoop,
        triggerLoop: () => registeredCallback?.(16),
    };
}

beforeEach(() => {
    loadRequests.length = 0;
    mockDisconnect.mockClear();
    mockObserve.mockClear();
    mockCameraDispose.mockClear();
    vi.stubGlobal("window", { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 });
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe = mockObserve;
            disconnect = mockDisconnect;
        },
    );
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("VRMScene 非同期初期化と開始・破棄", () => {
    it.each(["model-first", "renderer-first"] as const)(
        "%s の完了順序でも両方の成功を待ち、初期化成功後のみ render:ready と描画を開始する",
        async (order) => {
            const diagSpy = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});
            const rendererDeferred = deferred<{
                renderer: RenderableSceneRenderer;
                selection: { forceWebGL: boolean; reason: "auto" };
                actualBackend: "webgpu";
            }>();
            const fake = createFakeRenderer();
            const root = createFakeDomRoot();

            const scene = new VRMScene({
                canvasRoot: root,
                characterControlLayer: root,
                vrmUrl: "model.vrm",
                rendererMode: "webgpu",
                createWebGpuRenderer: () => rendererDeferred.promise,
            });

            // 初期化前は描画も render:ready 記録も行われない。
            scene.start();
            scene.renderOnce(42);
            expect(fake.render).not.toHaveBeenCalled();
            expect(diagSpy).not.toHaveBeenCalledWith("render", "ready");

            let resolved = false;
            void scene.ready.then(() => {
                resolved = true;
            });

            if (order === "model-first") {
                loadRequests[0]?.resolve(createFakeGltf());
                await Promise.resolve();
                await Promise.resolve();
                expect(resolved).toBe(false);
                rendererDeferred.resolve({
                    renderer: fake.renderer,
                    selection: { forceWebGL: false, reason: "auto" },
                    actualBackend: "webgpu",
                });
            } else {
                rendererDeferred.resolve({
                    renderer: fake.renderer,
                    selection: { forceWebGL: false, reason: "auto" },
                    actualBackend: "webgpu",
                });
                await Promise.resolve();
                await Promise.resolve();
                expect(resolved).toBe(false);
                loadRequests[0]?.resolve(createFakeGltf());
            }

            await scene.ready;
            expect(resolved).toBe(true);
            expect(scene.actualBackend).toBe("webgpu");
            expect(diagSpy).toHaveBeenCalledWith("render", "ready");
            expect(fake.setAnimationLoop).toHaveBeenCalledOnce();
            expect(fake.render).toHaveBeenCalledOnce();
            expect(root.children).toHaveLength(1);

            scene.dispose();
            expect(mockDisconnect).toHaveBeenCalledOnce();
            expect(fake.dispose).toHaveBeenCalledOnce();
            expect(root.children).toHaveLength(0);
        },
    );

    it("初期化待機中や非同期ループ登録待ち中の破棄で後着資源を回収し、古い描画コールバックを動かさない", async () => {
        const diagSpy = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});

        // 1. 初期化待ち中の破棄
        const initDeferred = deferred<{
            renderer: RenderableSceneRenderer;
            selection: { forceWebGL: boolean; reason: "auto" };
            actualBackend: "webgl2";
        }>();
        const lateFake = createFakeRenderer();
        const root1 = createFakeDomRoot();
        const scene1 = new VRMScene({
            canvasRoot: root1,
            characterControlLayer: root1,
            vrmUrl: "a.vrm",
            rendererMode: "webgpu",
            createWebGpuRenderer: () => initDeferred.promise,
        });
        scene1.start();
        scene1.dispose();
        initDeferred.resolve({
            renderer: lateFake.renderer,
            selection: { forceWebGL: false, reason: "auto" },
            actualBackend: "webgl2",
        });
        await expect(scene1.ready).rejects.toThrow();
        expect(lateFake.dispose).toHaveBeenCalledOnce();
        expect(lateFake.setAnimationLoop).not.toHaveBeenCalled();
        expect(root1.children).toHaveLength(0);
        expect(diagSpy).not.toHaveBeenCalledWith("render", "ready");

        // 2. 非同期 setAnimationLoop 登録待ち中の破棄
        const loopDeferred = deferred<void>();
        const loopFake = createFakeRenderer(loopDeferred);
        const root2 = createFakeDomRoot();
        const scene2 = new VRMScene({
            canvasRoot: root2,
            characterControlLayer: root2,
            vrmUrl: "b.vrm",
            rendererMode: "webgpu",
            createWebGpuRenderer: async () => ({
                renderer: loopFake.renderer,
                selection: { forceWebGL: false, reason: "auto" },
                actualBackend: "webgpu",
            }),
        });
        scene2.start();
        await vi.waitFor(() => expect(loopFake.setAnimationLoop).toHaveBeenCalledOnce());
        const callsBeforeDispose = loopFake.render.mock.calls.length;
        scene2.dispose();
        loopDeferred.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(loopFake.setAnimationLoop).toHaveBeenLastCalledWith(null);
        loopFake.triggerLoop();
        expect(loopFake.render).toHaveBeenCalledTimes(callsBeforeDispose);
        expect(mockCameraDispose).toHaveBeenCalledTimes(2);
    });

    it("非同期ループ登録が失敗した場合はモデル読込中でも ready を拒否する", async () => {
        const loopDeferred = deferred<void>();
        const loopFake = createFakeRenderer(loopDeferred);
        const root = createFakeDomRoot();
        const scene = new VRMScene({
            canvasRoot: root,
            characterControlLayer: root,
            vrmUrl: "fail-loop.vrm",
            rendererMode: "webgpu",
            createWebGpuRenderer: async () => ({
                renderer: loopFake.renderer,
                selection: { forceWebGL: false, reason: "auto" },
                actualBackend: "webgpu",
            }),
        });
        scene.start();
        await vi.waitFor(() => expect(loopFake.setAnimationLoop).toHaveBeenCalledOnce());
        loopDeferred.reject(new Error("loop registration failed"));
        await expect(scene.ready).rejects.toThrow("loop registration failed");
        scene.dispose();
    });
});
