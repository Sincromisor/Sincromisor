import { VRMExpression, VRMExpressionManager } from "@pixiv/three-vrm";
import { HemisphereLight, Scene, Timer } from "three";
import { afterEach, expect, it, vi } from "vitest";
import { FaceMorphController } from "../../behavior/faceMorphController";
import { LookingGlassVRMScene } from "../../lookingGlass/lookingGlassVrmScene";
import { VRM360Scene } from "../../vrm360/vrm360Scene";
import { VRMCharacterManager } from "../../vrmCharacter/vrmCharacterManager";
import { VrmContactShadow } from "../vrmContactShadow";
import { VRMLight } from "../vrmLight";
import {
    DEFAULT_MAX_RENDER_PIXEL_RATIO,
    resolveEffectiveRenderPixelRatio,
} from "../vrmRenderResolution";
import { VRMScene } from "../vrmScene";
import {
    attachRendererBindings,
    type RenderableSceneRenderer,
    resizeVrmRenderer,
} from "../vrmSceneRendererLifecycle";
import { resolveWindowEnvironment } from "../windowEnvironment";

vi.mock("@lookingglass/webxr", () => ({
    LookingGlassConfig: {},
    LookingGlassWebXRPolyfill: class {},
}));

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it("通常・XR・単発描画の順序と予約、時刻の取得位置を維持する", () => {
    const calls: string[] = [];
    let nowMs = 100;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    const requestAnimationFrame = vi.fn();
    vi.stubGlobal("window", { requestAnimationFrame });
    let frame: ((time: number) => void) | undefined;
    const setAnimationLoop = vi.fn((callback: (time: number) => void) => {
        frame = callback;
    });
    const characterUpdate = vi.fn((timestamp = performance.now()) => {
        calls.push(`character:${timestamp}`);
    });
    // WebGL資源を作らず、公開入口から本番のフレーム処理と予約処理を実行する。
    const scene: VRMScene = Object.create(VRMScene.prototype);
    Object.assign(scene, {
        xrMode: false,
        scene: {},
        vrmCamera: { camera: {} },
        vrmCharacterManager: { update: characterUpdate },
        updateScene: () => {
            calls.push("environment");
            nowMs += 1;
        },
        renderer: {
            xr: { isPresenting: false },
            render: () => calls.push("render"),
            setAnimationLoop,
        },
    });
    scene.start();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(calls.splice(0)).toEqual(["environment", "character:101", "render"]);
    expect(setAnimationLoop).toHaveBeenCalledOnce();
    frame?.(999);
    expect(calls.splice(0)).toEqual(["environment", "character:102", "render"]);
    Object.assign(scene, { xrMode: true });
    scene.start();
    expect(calls).toEqual([]);
    expect(setAnimationLoop).toHaveBeenCalledTimes(2);
    expect(frame).toBeDefined();
    frame?.(999);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(calls.splice(0)).toEqual(["environment", "character:103", "render"]);
    scene.renderOnce(42);
    expect(calls.splice(0)).toEqual(["environment", "character:42", "render"]);
    scene.renderOnce();
    expect(calls).toEqual(["environment", "character:104", "render"]);
    expect(characterUpdate).toHaveBeenCalledTimes(5);
});

it.each([true, false])("室内表示の有無（%s）に応じて人物と透過の両方に床影が従う", (indoor) => {
    const scene: VRMScene = Object.create(VRMScene.prototype);
    const shadow = indoor ? new VrmContactShadow() : undefined;
    Object.assign(scene, {
        contactShadow: shadow,
        vrmLight: new VRMLight(),
        vrmCharacterManager: { setVisible: vi.fn() },
    });
    const visible = () => Boolean(shadow?.visible && shadow.material.visible);
    scene.setCharacterVisible(true);
    scene.setConversationScene("room");
    expect(visible()).toBe(indoor);
    scene.setCharacterVisible(false);
    expect(visible()).toBe(false);
    scene.setConversationScene("obs");
    scene.setCharacterVisible(true);
    expect(visible()).toBe(false);
    scene.setConversationScene("room");
    expect(visible()).toBe(indoor);
});

it("半球光を含む室内照明を往復し、選択中の光だけを使う", () => {
    const runtime: VRMScene = Object.create(VRMScene.prototype);
    const scene = new Scene();
    const light = new VRMLight();
    Object.assign(runtime, { scene, vrmLight: light, contactShadow: new VrmContactShadow() });
    for (const [id, ambient, hemi] of [
        ["room", 1.1, 0],
        ["room-hemisphere", 0.15, 0.5],
        ["room-low", 0.65, 0],
        ["room", 1.1, 0],
    ] as const) {
        runtime.setConversationScene(id);
        expect(light.light.intensity).toBe(1.7);
        expect(light.ambientLight.intensity).toBe(ambient);
        expect(
            scene.children
                .filter((child) => child instanceof HemisphereLight)
                .map((light) => light.intensity),
        ).toEqual(hemi ? [hemi] : []);
    }
});

it("同じ窓辺で時刻と天候を変えると、表示中の人物の照明が更新される", () => {
    const runtime: VRMScene = Object.create(VRMScene.prototype);
    const scene = new Scene();
    const light = new VRMLight();
    Object.assign(runtime, { scene, vrmLight: light, contactShadow: new VrmContactShadow() });
    const noon = new Date(2026, 6, 1, 12);
    const settings = { windowMonth: "live", windowHour: "live", windowWeather: "sunny" } as const;
    runtime.setConversationScene("window", resolveWindowEnvironment(settings, noon));
    const sunnyIntensity = light.light.intensity;
    runtime.setConversationScene(
        "window",
        resolveWindowEnvironment({ ...settings, windowWeather: "rain" }, noon),
    );
    expect(light.light.intensity).toBeLessThan(sunnyIntensity);
    const rainyIntensity = light.light.intensity;
    runtime.setConversationScene(
        "window",
        resolveWindowEnvironment({ ...settings, windowHour: 0, windowWeather: "rain" }, noon),
    );
    expect(light.light.intensity).toBeLessThan(rainyIntensity);
    runtime.setConversationScene("room");
    expect(light.light.intensity).toBe(1.7);
});

it("高ピクセル比時に3D内部解像度を上限へ抑え、リサイズや標準XRのsessionend後も維持し、OBSでは固定品質を保つ", () => {
    vi.stubGlobal("window", { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 3 });
    expect(resolveEffectiveRenderPixelRatio({ devicePixelRatio: 3, isObs: false })).toBe(
        DEFAULT_MAX_RENDER_PIXEL_RATIO,
    );
    expect(
        resolveEffectiveRenderPixelRatio({
            devicePixelRatio: 3,
            resolutionScale: 0.75,
            isObs: false,
        }),
    ).toBeCloseTo(1.125, 5);
    // OBS では上限やスケールによる品質変動を行わない。
    expect(
        resolveEffectiveRenderPixelRatio({
            devicePixelRatio: 2,
            resolutionScale: 0.75,
            isObs: true,
        }),
    ).toBe(2);

    const setSize = vi.fn();
    const setPixelRatio = vi.fn();
    const updateAspect = vi.fn();
    const xrListeners = new Map<string, () => void>();
    const xrState = {
        enabled: false,
        isPresenting: false,
        addEventListener: vi.fn((type: string, listener: () => void) => {
            xrListeners.set(type, listener);
        }),
        removeEventListener: vi.fn((type: string) => {
            xrListeners.delete(type);
        }),
    };
    const fakeDomElement = { parentElement: null };
    const fakeRenderer = {
        domElement: fakeDomElement,
        xr: xrState,
        shadowMap: { enabled: false },
        outputColorSpace: "srgb",
        setSize,
        setPixelRatio,
        setAnimationLoop: vi.fn(),
        render: vi.fn(),
    } as unknown as RenderableSceneRenderer; // reason: レイアウト・XR sessionend 境界のみを検証する最小スタブ。
    const canvasRoot = {
        clientWidth: 1000,
        clientHeight: 500,
        appendChild: vi.fn(),
        removeChild: vi.fn(),
    } as unknown as HTMLDivElement; // reason: DOM 生成なしで canvas 配置とサイズ読み取りを検証する最小スタブ。
    const scene: VRMScene = Object.create(VRMScene.prototype);
    Object.assign(scene, {
        disposed: false,
        renderResolutionScale: 1,
        canvasRoot,
        vrmCamera: { updateAspect },
        renderer: fakeRenderer,
    });
    const cleanups = attachRendererBindings({
        renderer: fakeRenderer,
        canvasRoot,
        xrMode: false,
        xrSessionMode: "immersive-vr",
        onResize: () =>
            resizeVrmRenderer(
                fakeRenderer,
                (aspect) => updateAspect(aspect),
                canvasRoot,
                scene.getEffectivePixelRatio(),
            ),
    });

    scene.setRenderResolutionScale(0.8);
    expect(setPixelRatio.mock.calls[setPixelRatio.mock.calls.length - 1]?.[0]).toBeCloseTo(1.2, 5);
    // XR 提示中は Three.js に委ねてリサイズ・ピクセル比を変更しない。
    xrState.isPresenting = true;
    setPixelRatio.mockClear();
    scene.setRenderResolutionScale(0.6);
    expect(setPixelRatio).not.toHaveBeenCalled();
    // 標準 XR の sessionend を受けると、提示中に変更された最新スケール（0.6）と上限（1.5）が自動で再適用される。
    xrState.isPresenting = false;
    xrListeners.get("sessionend")?.();
    expect(setPixelRatio.mock.calls[setPixelRatio.mock.calls.length - 1]?.[0]).toBeCloseTo(0.9, 5);
    for (const fn of cleanups) fn();
    expect(xrState.removeEventListener).toHaveBeenCalledOnce();
});

it("通常画面の非表示時に内部rAF含めループを休止し、再表示時に姿勢・口形・体幹・揺れ物の跳びを防ぎ、喪失中再表示でも初期化する", () => {
    const setAnimationLoop = vi.fn();
    const stopInternalAnimation = vi.fn();
    const render = vi.fn();
    const resetMotionTimer = vi.fn();
    const update = vi.fn();
    const normalScene: VRMScene = Object.create(VRMScene.prototype);
    Object.assign(normalScene, {
        xrMode: false,
        disposed: false,
        startRequested: true,
        characterVisible: true,
        pausedForHidden: false,
        scene: {},
        vrmCamera: { camera: {} },
        vrmCharacterManager: { setVisible: vi.fn(), resetMotionTimer, update },
        renderer: {
            xr: { isPresenting: false },
            render,
            setAnimationLoop,
            _animation: { stop: stopInternalAnimation },
        },
    });

    normalScene.setCharacterVisible(false);
    expect(render).toHaveBeenCalledTimes(1);
    expect(setAnimationLoop).toHaveBeenLastCalledWith(null);
    expect(stopInternalAnimation).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();

    normalScene.setCharacterVisible(true);
    expect(resetMotionTimer).toHaveBeenCalledOnce();
    expect(setAnimationLoop).toHaveBeenLastCalledWith(expect.any(Function));

    // 休止中に単発描画 renderOnce() を呼んでも Three.js 内部 rAF を残さない。
    stopInternalAnimation.mockClear();
    normalScene.setCharacterVisible(false);
    stopInternalAnimation.mockClear();
    normalScene.renderOnce(500);
    expect(stopInternalAnimation).toHaveBeenCalledOnce();

    // 非表示中に描画器を喪失し、復旧待ちのまま再表示した場合もタイマー初期化を逃さない。
    resetMotionTimer.mockClear();
    Object.assign(normalScene, { renderer: undefined });
    normalScene.setCharacterVisible(true);
    expect(resetMotionTimer).toHaveBeenCalledOnce();

    // VRMCharacterManager.resetMotionTimer() で vrm.update(0)・口形バネ・体幹経過秒の連続性を維持する。
    const expressions = new VRMExpressionManager();
    expressions.registerExpression(new VRMExpression("aa"));
    const mouthController = new FaceMorphController(expressions);
    const compose = vi.fn<
        (input: { chatTorso?: { elapsedSeconds: number } }) => { status: "unavailable" }
    >(() => ({ status: "unavailable" }));
    const vrmUpdate = vi.fn();
    const manager: VRMCharacterManager = Object.create(VRMCharacterManager.prototype);
    let aiSpeaking = true;
    const makeSnapshot = (nowMs: number) => ({
        nowMs,
        talkMode: "chat" as const,
        state: "speaking" as const,
        vad: { isSpeech: false },
        gaze: { detected: false, trackingEnabled: false, targetX: 0.5, targetY: 0.5 },
        faceMotion: { trackingEnabled: false, detected: false, confidence: 0 },
        poseMotion: { trackingEnabled: false, detected: false, confidence: 0 },
        motionPolicy: {
            allowPoseRetarget: false,
            allowFaceRetarget: false,
            allowAiLipSync: true,
            idleMotionScale: 1,
        },
        aiSpeech: {
            sessionGeneration: 1,
            isSpeaking: aiSpeaking,
            currentMoraId: aiSpeaking ? 1 : undefined,
            currentVowel: aiSpeaking ? "A" : undefined,
            currentLengthSeconds: 0.2,
            currentMoraDeadlineMs: nowMs + 200,
        },
    });
    const resetFaceClock = vi.fn();
    Object.assign(manager, {
        timer: new Timer(),
        vrm: { update: vrmUpdate },
        mouthMorphController: mouthController,
        behaviorState: {
            motionClock: { evaluate: () => ({ series: 0 }) },
            update: (nowMs: number) => makeSnapshot(nowMs),
        },
        sincroFaceRetargeter: { retarget: () => ({ expressions: {} }), resetClock: resetFaceClock },
        sincroPoseRetargeter: { retarget: () => ({ active: false }), reset: vi.fn() },
        poseComposer: { compose, reset: vi.fn() },
        motionTuning: {},
        defaultPosition: { clone: () => ({}) },
        characterPosition: {},
        hipsBasePosition: {
            copy() {
                return this;
            },
            add() {
                return this;
            },
        },
        motionElapsedSeconds: 0,
    });
    manager.update(1000);
    const torsoAfterFirst =
        compose.mock.calls[compose.mock.calls.length - 1]?.[0]?.chatTorso?.elapsedSeconds ?? 0;
    manager.update(1080);
    const mouthBeforePause = expressions.getValue("aa") ?? 0;
    expect(mouthBeforePause).toBeGreaterThan(0.2);
    const torsoBeforePause =
        compose.mock.calls[compose.mock.calls.length - 1]?.[0]?.chatTorso?.elapsedSeconds ?? 0;
    expect(torsoBeforePause - torsoAfterFirst).toBeCloseTo(0.08, 3);

    // 60秒休止して発話が終了した状態で再開しても、最初のフレームで口形・体幹・VRM時間が跳ばない。
    manager.resetMotionTimer();
    expect(resetFaceClock).toHaveBeenCalledOnce();
    aiSpeaking = false;
    manager.update(61080);
    expect(vrmUpdate).toHaveBeenLastCalledWith(0);
    expect(expressions.getValue("aa")).toBeCloseTo(mouthBeforePause, 5);
    const torsoOnResume =
        compose.mock.calls[compose.mock.calls.length - 1]?.[0]?.chatTorso?.elapsedSeconds;
    expect(torsoOnResume).toBeCloseTo(torsoBeforePause ?? 0, 5);

    manager.update(61096);
    expect(vrmUpdate).toHaveBeenLastCalledWith(0.016);
    expect(expressions.getValue("aa")).toBeLessThan(mouthBeforePause);
    expect(expressions.getValue("aa")).toBeGreaterThan(0);
});

it("XR提示中・LookingGlass・360度動画ではキャラクター非表示でも背景・照明・描画ループを継続する", () => {
    // 1. 通常シーンでも XR 提示中（isPresenting: true）なら休止しない。
    const presentingLoop = vi.fn();
    const presentingScene: VRMScene = Object.create(VRMScene.prototype);
    Object.assign(presentingScene, {
        xrMode: false,
        disposed: false,
        startRequested: true,
        characterVisible: true,
        pausedForHidden: false,
        scene: {},
        vrmCamera: { camera: {} },
        vrmCharacterManager: { setVisible: vi.fn(), resetMotionTimer: vi.fn(), update: vi.fn() },
        renderer: { xr: { isPresenting: true }, render: vi.fn(), setAnimationLoop: presentingLoop },
    });
    presentingScene.setCharacterVisible(false);
    expect(presentingLoop).not.toHaveBeenCalled();

    // 2. LookingGlassVRMScene は非表示でも休止しない。
    const lgLoop = vi.fn();
    const lgScene: LookingGlassVRMScene = Object.create(LookingGlassVRMScene.prototype);
    Object.assign(lgScene, {
        xrMode: true,
        disposed: false,
        startRequested: true,
        characterVisible: true,
        pausedForHidden: false,
        scene: {},
        vrmCamera: { camera: {} },
        vrmCharacterManager: { setVisible: vi.fn(), resetMotionTimer: vi.fn(), update: vi.fn() },
        renderer: { xr: { isPresenting: false }, render: vi.fn(), setAnimationLoop: lgLoop },
    });
    lgScene.setCharacterVisible(false);
    expect(lgLoop).not.toHaveBeenCalled();

    // 3. VRM360Scene はキャラクター非表示でもループを止めず、動画由来の照明更新を継続する。
    const v360Loop = vi.fn();
    const v360Render = vi.fn();
    const getLightingUpdate = vi.fn(() => ({
        changed: true,
        position: [1, 2, 3] as [number, number, number],
        intensity: 1.4,
    }));
    const setPotision = vi.fn();
    const setIntensity = vi.fn();
    const setSpherePos = vi.fn();
    const v360Scene: VRM360Scene = Object.create(VRM360Scene.prototype);
    Object.assign(v360Scene, {
        xrMode: true,
        disposed: false,
        startRequested: true,
        characterVisible: true,
        pausedForHidden: false,
        scene: {},
        vrmCamera: { camera: {} },
        vrmLight: { setPotision, setIntensity, posX: 1, posY: 2, posZ: 3 },
        lightSphere: { position: { set: setSpherePos } },
        sphereVideo: { getLightingUpdate },
        vrmCharacterManager: { setVisible: vi.fn(), resetMotionTimer: vi.fn(), update: vi.fn() },
        renderer: { xr: { isPresenting: false }, render: v360Render, setAnimationLoop: v360Loop },
    });
    v360Scene.setCharacterVisible(false);
    expect(v360Loop).not.toHaveBeenCalled();
    v360Scene.renderOnce(100);
    expect(getLightingUpdate).toHaveBeenCalledOnce();
    expect(setPotision).toHaveBeenCalledWith([1, 2, 3]);
    expect(setIntensity).toHaveBeenCalledWith(1.4);
    expect(setSpherePos).toHaveBeenCalledWith(1, 2, 3);
    expect(v360Render).toHaveBeenCalledOnce();
});
