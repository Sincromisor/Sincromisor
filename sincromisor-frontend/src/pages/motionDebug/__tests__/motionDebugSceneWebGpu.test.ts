import { Group, type Vector2 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharacterBehaviorState } from "../../../character/behavior/characterBehaviorState";
import type { SincroMotionDebugFrame } from "../../../character/motionEvaluation/motionDebugLogSchema";
import { DEFAULT_SINCRO_POSE_RETARGET_CONFIG } from "../../../character/retargeting/sincroPoseRetargeter";
import type {
    VrmRendererActualBackend,
    VrmRendererBackendSelection,
} from "../../../character/scene/vrmRendererBackend";
import type { RenderableSceneRenderer } from "../../../character/scene/vrmSceneRendererLifecycle";
import { DebugConsoleManager } from "../../../features/debug/model/debugConsoleManager";
import { MotionDebugFrameCapture } from "../motionDebugFrameCapture";
import { MotionDebugReplayRuntime } from "../motionDebugReplayRuntime";
import { MotionDebugSceneRuntime } from "../motionDebugSceneRuntime";
import { MotionDebugTrackerBridge } from "../motionDebugTrackerBridge";
import type { MotionDebugPoseOverlayRenderer } from "../poseOverlayRenderer";
import {
    createLiveSnapshot,
    createManifest,
    createPoseSnapshot,
} from "./motionDebugViewerTestFixtures";

const { loadVrmModelMock } = vi.hoisted(() => ({
    loadVrmModelMock: vi.fn(),
}));

vi.mock("../../../character/vrmCharacter/vrmModelLoader", () => ({
    loadVrmModel: loadVrmModelMock,
}));

vi.mock("../../../character/scene/vrmCamera", () => ({
    VRMCamera: class {
        camera = {};
        updateAspect() {}
        setPitchCompensationDeg() {}
        setViewPose() {}
        refreshInteractionBindings() {}
        dispose() {}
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

function createFakeDomElement(): HTMLCanvasElement {
    const listeners = new Map<string, Set<EventListener>>();
    return {
        parentElement: null,
        addEventListener(type: string, cb: EventListener) {
            const set = listeners.get(type) ?? new Set<EventListener>();
            set.add(cb);
            listeners.set(type, set);
        },
        removeEventListener(type: string, cb: EventListener) {
            listeners.get(type)?.delete(cb);
        },
    } as unknown as HTMLCanvasElement; // reason: DOM Canvas イベント購読と配置だけを検証する最小スタブ。
}

function createFakeCanvasRoot(): HTMLDivElement {
    const children: unknown[] = [];
    return {
        clientWidth: 640,
        clientHeight: 480,
        appendChild(el: { parentElement: unknown }) {
            el.parentElement = this;
            children.push(el);
            return el;
        },
        removeChild(el: { parentElement: unknown }) {
            const idx = children.indexOf(el);
            if (idx >= 0) children.splice(idx, 1);
            el.parentElement = null;
            return el;
        },
    } as unknown as HTMLDivElement; // reason: キャンバス追加・回収だけを検証する最小親要素スタブ。
}

function createFakeRenderer(backend: VrmRendererActualBackend): RenderableSceneRenderer {
    const domElement = createFakeDomElement();
    return {
        domElement,
        xr: { enabled: false },
        shadowMap: { enabled: false },
        outputColorSpace: "srgb",
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        getPixelRatio: () => 1,
        getDrawingBufferSize: (target: Vector2) => target.set(640, 480),
        setAnimationLoop: vi.fn(),
        render: vi.fn(),
        dispose: vi.fn(),
        backend: backend === "webgpu" ? { isWebGPUBackend: true } : { isWebGLBackend: true },
        isWebGPURenderer: true,
    };
}

function createRecordingText(timesMs: number[]): string {
    const frames: SincroMotionDebugFrame[] = timesMs.map((mediaTimeMs, frameIndex) => ({
        frameIndex,
        timestamp: { mediaTimeMs },
        video: { width: 1280, height: 720 },
        poseSnapshot: createPoseSnapshot(mediaTimeMs),
    }));
    return [
        JSON.stringify({ recordType: "manifest", manifest: createManifest() }),
        ...frames.map((frame) => JSON.stringify({ recordType: "frame", frame })),
    ].join("\n");
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    loadVrmModelMock.mockReset();
});

function createFakeLoadedVrm() {
    const group = new Group();
    return {
        scene: group,
        userData: {
            vrm: {
                scene: group,
                meta: { metaVersion: "1" },
                update: vi.fn(),
                humanoid: {
                    getRawBoneNode: () => null,
                    getNormalizedBoneNode: () => null,
                    setNormalizedPose: vi.fn(),
                    resetNormalizedPose: vi.fn(),
                },
                expressionManager: undefined,
                lookAt: undefined,
            },
        },
    };
}

describe("MotionDebugSceneRuntime + MotionDebugReplayRuntime (WebGPURenderer)", () => {
    it("自動選択と WebGL 2 固定指定が共通描画器生成へ渡り、実バックエンドを取得でき、RAF を重複登録しない", async () => {
        const rafCalls: FrameRequestCallback[] = [];
        const cancelRaf = vi.fn();
        vi.stubGlobal("document", { querySelector: () => ({}) });
        vi.stubGlobal("window", {
            innerWidth: 640,
            innerHeight: 480,
            devicePixelRatio: 1,
            location: { search: "" },
            requestAnimationFrame: (cb: FrameRequestCallback) => {
                rafCalls.push(cb);
                return rafCalls.length;
            },
            cancelAnimationFrame: cancelRaf,
        });
        loadVrmModelMock.mockImplementation(async () => createFakeLoadedVrm());

        const calls: Array<{ page: string; forceWebGL?: boolean }> = [];
        const makeRuntime = (forceWebGL: boolean | undefined, backend: VrmRendererActualBackend) =>
            new MotionDebugSceneRuntime({
                characterRoot: createFakeCanvasRoot(),
                characterControlLayer: {} as HTMLDivElement, // reason: モックされた VRMCamera に渡す最小ダミー。
                vrmUrl: "/characters/default.vrm",
                initialRetargetConfig: {
                    armIkMode: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.armIkMode,
                    armIkStrength: 0.7,
                    armIkTargetScale: 1,
                    smoothingMs: 120,
                    minConfidence: 0.35,
                },
                video: { videoWidth: 640, videoHeight: 480 } as HTMLVideoElement, // reason: オーバーレイ参照用の最小ダミー。
                overlayRenderer: { render: vi.fn() } as unknown as MotionDebugPoseOverlayRenderer, // reason: 描画呼び出し検証用の最小ダミー。
                getLatestPoseSnapshot: () => createPoseSnapshot(0),
                renderSnapshot: vi.fn(),
                forceWebGL,
                createWebGpuRenderer: async (opts) => {
                    calls.push({ page: opts.page, forceWebGL: opts.forceWebGL });
                    const selection: VrmRendererBackendSelection =
                        opts.forceWebGL !== undefined
                            ? { forceWebGL: opts.forceWebGL, reason: "override" }
                            : { forceWebGL: false, reason: "auto" };
                    return {
                        renderer: createFakeRenderer(backend),
                        selection,
                        actualBackend: backend,
                    };
                },
            });

        const autoRuntime = makeRuntime(undefined, "webgpu");
        await autoRuntime.ready;
        expect(autoRuntime.getActualBackend()).toBe("webgpu");
        expect(autoRuntime.renderMetrics(new MotionDebugFrameCapture()).backend).toBe("webgpu");

        // 二重呼び出しでもオーバーレイ RAF は 1 回だけ予約する。
        autoRuntime.startRenderLoop();
        autoRuntime.startRenderLoop();
        expect(rafCalls).toHaveLength(1);
        autoRuntime.dispose();
        expect(cancelRaf).toHaveBeenCalledOnce();

        const glRuntime = makeRuntime(true, "webgl2");
        await glRuntime.ready;
        expect(glRuntime.getActualBackend()).toBe("webgl2");
        expect(calls).toEqual([
            { page: "motion-debug", forceWebGL: undefined },
            { page: "motion-debug", forceWebGL: true },
        ]);
        glRuntime.dispose();
    });

    it("初期化を遅らせた状態で再生開始しても先頭フレームを欠落せず明示時刻を保ち、準備中の停止・切替で古い再生を開始しない", async () => {
        const behaviorState = CharacterBehaviorState.getManager();
        const debugConsole = DebugConsoleManager.getManager();
        const tracker = new MotionDebugTrackerBridge({
            video: { videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement, // reason: 再生境界テスト用の最小 video スタブ。
            camera: undefined as never,
            recording: undefined as never,
            behaviorState,
            debugConsole,
            overlayRenderer: { render() {} } as unknown as MotionDebugPoseOverlayRenderer, // reason: 描画未検証の最小ダミー。
            getAvatarMotionProfile: () => undefined,
            onLiveFrame() {},
            onError(error) {
                throw error;
            },
        });

        const readyDeferred = deferred<void>();
        let ready = false;
        const renderedTimes: number[] = [];
        const statusCalls: Array<[string, string]> = [];
        const sceneStub = {
            get ready() {
                return readyDeferred.promise;
            },
            isReady: () => ready,
            getSceneError: () => undefined,
            renderOnce: (mediaTimeMs: number) => {
                renderedTimes.push(mediaTimeMs);
            },
        } as unknown as MotionDebugSceneRuntime; // reason: 初期化遅延と単発描画時刻の観測に特化した最小スタブ。

        const runtime: MotionDebugReplayRuntime = new MotionDebugReplayRuntime({
            tracker,
            behaviorState,
            debugConsole,
            scene: sceneStub,
            getSnapshot: () => ({
                ...createLiveSnapshot(),
                ...tracker.snapshotState(),
                ...runtime.snapshotState(),
            }),
            setStatus: (status, message) => statusCalls.push([status, message]),
            setAutoViewerMode() {},
            renderSnapshot() {},
            stopActiveRuntime() {
                runtime.clearTimer();
                runtime.resetCanonicalState();
                tracker.resetReliabilityState();
                runtime.resetTemporalState();
            },
        });

        await runtime.loadRecording(createRecordingText([1234, 2345]));
        // 準備未完了の間に再生開始 → 先頭フレームはまだ進めない。
        const initialResult = runtime.startReplay({ mode: "pose-snapshot", autoplay: false });
        expect(initialResult.ok).toBe(false);
        expect(renderedTimes).toEqual([]);

        // 準備完了すると先頭フレーム (frameIndex=0, mediaTimeMs=1234) が欠落せず明示時刻で描画される。
        ready = true;
        readyDeferred.resolve(undefined);
        await readyDeferred.promise;
        await Promise.resolve();
        expect(renderedTimes).toEqual([1234]);
        expect(runtime.getReplayState().currentFrameIndex).toBe(0);

        // 次の遅延シナリオ: 準備中に stopReplay / clearTimer で取り消すと完了後も古い再生を開始しない。
        const secondDeferred = deferred<void>();
        let secondReady = false;
        const secondTimes: number[] = [];
        const runtime2: MotionDebugReplayRuntime = new MotionDebugReplayRuntime({
            tracker,
            behaviorState,
            debugConsole,
            scene: {
                get ready() {
                    return secondDeferred.promise;
                },
                isReady: () => secondReady,
                getSceneError: () => undefined,
                renderOnce: (mediaTimeMs: number) => secondTimes.push(mediaTimeMs),
            } as unknown as MotionDebugSceneRuntime, // reason: 待機中キャンセルの検証用最小スタブ。
            getSnapshot: () => ({
                ...createLiveSnapshot(),
                ...tracker.snapshotState(),
                ...runtime2.snapshotState(),
            }),
            setStatus: (status, message) => statusCalls.push([status, message]),
            setAutoViewerMode() {},
            renderSnapshot() {},
            stopActiveRuntime() {
                runtime2.clearTimer();
            },
        });
        await runtime2.loadRecording(createRecordingText([5555, 6666]));
        runtime2.startReplay({ mode: "pose-snapshot", autoplay: false });
        runtime2.stopReplay();
        secondReady = true;
        secondDeferred.resolve(undefined);
        await secondDeferred.promise;
        await Promise.resolve();
        expect(secondTimes).toEqual([]);
        expect(statusCalls.some(([status]) => status === "loading")).toBe(true);
    });

    it("描画器初期化失敗を画面状態へ通知し、未処理拒否を残さず再生開始を拒否する", async () => {
        const onSceneError = vi.fn();
        vi.stubGlobal("document", { querySelector: () => ({}) });
        vi.stubGlobal("window", {
            innerWidth: 640,
            innerHeight: 480,
            devicePixelRatio: 1,
            location: { search: "" },
            requestAnimationFrame: vi.fn(),
            cancelAnimationFrame: vi.fn(),
        });
        loadVrmModelMock.mockImplementation(async () => createFakeLoadedVrm());

        const sceneRuntime = new MotionDebugSceneRuntime({
            characterRoot: createFakeCanvasRoot(),
            characterControlLayer: {} as HTMLDivElement, // reason: モックされた VRMCamera へ渡す最小ダミー。
            vrmUrl: "/characters/default.vrm",
            initialRetargetConfig: {
                armIkMode: DEFAULT_SINCRO_POSE_RETARGET_CONFIG.armIkMode,
                armIkStrength: 0.7,
                armIkTargetScale: 1,
                smoothingMs: 120,
                minConfidence: 0.35,
            },
            video: { videoWidth: 640, videoHeight: 480 } as HTMLVideoElement, // reason: 最小ダミー。
            overlayRenderer: { render: vi.fn() } as unknown as MotionDebugPoseOverlayRenderer, // reason: 最小ダミー。
            getLatestPoseSnapshot: () => createPoseSnapshot(0),
            renderSnapshot: vi.fn(),
            createWebGpuRenderer: async () => {
                throw new Error("webgpu and webgl2 unavailable");
            },
            onSceneError,
        });

        await expect(sceneRuntime.ready).rejects.toThrow("webgpu and webgl2 unavailable");
        expect(onSceneError).toHaveBeenCalledOnce();
        expect(sceneRuntime.isReady()).toBe(false);
        expect(sceneRuntime.getSceneError()).toBeInstanceOf(Error);
        sceneRuntime.dispose();
    });
});
