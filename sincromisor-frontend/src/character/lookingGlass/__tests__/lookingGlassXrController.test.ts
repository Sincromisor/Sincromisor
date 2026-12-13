import { LookingGlassConfig } from "@lookingglass/webxr";
import { PerspectiveCamera, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLookingGlassPolyfillActivatedForTests } from "../lookingGlassPolyfillLifecycle";
import { selectVrmFrameCamera } from "../lookingGlassView";
import type { LookingGlassXrRenderer } from "../lookingGlassVrButtonBridge";
import type { LookingGlassStateEventDetail } from "../lookingGlassWebXrState";
import { isLookingGlassXrSession } from "../lookingGlassXrBaseLayer";
import { LookingGlassXRController } from "../lookingGlassXrController";

const { bindInput, releaseInput } = vi.hoisted(() => {
    const releaseInput = vi.fn();
    return { releaseInput, bindInput: vi.fn(() => releaseInput) };
});

vi.mock("@lookingglass/webxr", () => ({
    LookingGlassConfig: {},
    LookingGlassWebXRPolyfill: class {},
}));
vi.mock("../lookingGlassSessionInput", () => ({ bindLookingGlassInput: bindInput }));

class Session extends EventTarget {
    end = vi.fn(async () => {
        this.dispatchEvent(new Event("end"));
    });
}

function deferred<T>() {
    let complete = (_value: T) => {};
    let fail = (_reason?: unknown) => {};
    const promise = new Promise<T>((resolve, reject) => {
        complete = resolve;
        fail = reject;
    });
    return { promise, resolve: complete, reject: fail };
}

function mockLayer() {
    return {
        framebufferHeight: 3360,
        getViewport: (i: number) => ({
            x: (i % 8) * 420,
            y: Math.floor(i / 8) * 560,
            width: 420,
            height: 560,
        }),
    };
}

function setup() {
    const requestSession = vi.fn<() => Promise<Session>>();
    const isSessionSupported = vi.fn(async () => true);
    vi.stubGlobal("navigator", { xr: { isSessionSupported, requestSession } });

    const states: LookingGlassStateEventDetail[] = [];
    window.addEventListener("sincro:looking-glass-state", (event) => states.push(event.detail));
    const layer = mockLayer();
    const renderer = {
        xr: {
            enabled: false,
            getBaseLayer: () => layer,
            setSession: vi.fn(async (_session: Session) => {}),
        },
        domElement: { style: { display: "" } },
    };
    // reason: Three.jsの描画器とXRセッション取得境界だけを置き換え、開始・停止の実装はそのまま使う。
    const controller = new LookingGlassXRController(renderer as unknown as LookingGlassXrRenderer);
    return { controller, renderer, states, requestSession, isSessionSupported };
}

describe("Looking Glassの開始と停止", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetLookingGlassPolyfillActivatedForTests();
        vi.stubGlobal("window", new EventTarget());
        vi.stubGlobal("document", { querySelectorAll: () => [] });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("各回の開始で視点を水平に戻し、描画先が行をまたいでも左下から順になる", async () => {
        const { controller, renderer, requestSession } = setup();
        const layer = renderer.xr.getBaseLayer();
        const original = layer.getViewport;
        for (let pass = 0; pass < 2; pass++) {
            LookingGlassConfig.trackballY = 0.4;
            requestSession.mockResolvedValueOnce(new Session());
            await controller.start();
            expect(LookingGlassConfig.trackballY).toBe(0);
            for (let i = 0; i < 48; i++) {
                const { x, y, width, height } = layer.getViewport(i);
                // Three.jsのWebGLBackendが行う変換も含めて、実際の描画先を調べる。
                const glY = layer.framebufferHeight - height - y;
                expect({ x, y: glY, width, height }).toEqual(original(i));
            }
            await controller.stop();
            expect(layer.getViewport).toBe(original);
        }
    });

    it("登録セッションだけ両端の視点から首の目標を求め、元の視点を動かさない", async () => {
        const { controller, requestSession } = setup();
        const session = new Session();
        const cameras = [-1, 3].map((x) => ({ position: new Vector3(x, 2, 4) }));
        const xr = {
            isPresenting: true,
            getSession: () => session as unknown as XRSession, // reason: セッションの同一性だけを模擬する。
            getCamera: () => ({ cameras }),
        };
        const view = {
            camera: new PerspectiveCamera(),
            lookingGlassCamera: new PerspectiveCamera(),
            headTargetPosition: undefined,
        };
        expect(selectVrmFrameCamera(xr, view)).toBe(view.camera);
        requestSession.mockResolvedValueOnce(session);
        await controller.start();
        expect(selectVrmFrameCamera(xr, view)).toBe(view.lookingGlassCamera);
        expect(view.headTargetPosition).toEqual(new Vector3(1, 2, 4));
        expect(cameras[0]?.position.x).toBe(-1);
        cameras.length = 0;
        selectVrmFrameCamera(xr, view);
        expect(view.headTargetPosition).toBeUndefined();
        xr.isPresenting = false;
        expect(selectVrmFrameCamera(xr, view)).toBe(view.camera);
        await controller.stop();
    });

    it("準備を待って停止した場合はセッションを取得しない", async () => {
        const warmed = deferred<boolean>();
        const { controller, requestSession, states, isSessionSupported } = setup();
        isSessionSupported.mockReturnValueOnce(warmed.promise);
        const start = controller.start();
        await controller.stop();
        expect(states[states.length - 1]?.state).toBe("stopping");
        warmed.resolve(true);
        await start;

        expect(requestSession).not.toHaveBeenCalled();
        expect(states[states.length - 1]?.state).toBe("idle");
    });

    it("取得待ちで停止すると後着セッションを終了し、次の明示開始だけを許可する", async () => {
        const pending = deferred<Session>();
        const { controller, renderer, states, requestSession } = setup();
        requestSession.mockReturnValueOnce(pending.promise);
        const start = controller.start();
        await vi.waitFor(() => expect(requestSession).toHaveBeenCalledTimes(1));
        await controller.stop();
        await controller.start();
        expect(states[states.length - 1]?.state).toBe("stopping");
        expect(requestSession).toHaveBeenCalledTimes(1);

        const cancelled = new Session();
        pending.resolve(cancelled);
        await start;
        expect(cancelled.end).toHaveBeenCalledTimes(1);
        expect(renderer.xr.setSession).not.toHaveBeenCalled();
        expect(renderer.domElement.style.display).toBe("");
        expect(bindInput).not.toHaveBeenCalled();
        expect(states[states.length - 1]?.state).toBe("idle");

        const next = new Session();
        requestSession.mockResolvedValueOnce(next);
        await controller.start();
        cancelled.dispatchEvent(new Event("end"));
        expect(states[states.length - 1]?.state).toBe("active");
        expect(renderer.domElement.style.display).toBe("none");
        expect(bindInput).toHaveBeenCalledTimes(1);
        expect(releaseInput).not.toHaveBeenCalled();
        await controller.stop();
        expect(states[states.length - 1]?.state).toBe("idle");
        expect(releaseInput).toHaveBeenCalledTimes(1);
    });

    it("取り消した取得が失敗してもエラー表示へ戻らない", async () => {
        const pending = deferred<Session>();
        const { controller, states, requestSession } = setup();
        requestSession.mockReturnValueOnce(pending.promise);
        const start = controller.start();
        await vi.waitFor(() => expect(requestSession).toHaveBeenCalledTimes(1));
        await controller.stop();
        pending.reject(new Error("cancelled request"));
        await start;
        expect(states.map(({ state }) => state)).toEqual(["starting", "stopping", "idle"]);
    });

    it("描画器への登録中の停止は登録完了後に終了し、視点操作を有効にしない", async () => {
        const registering = deferred<void>();
        const { controller, renderer, states, requestSession } = setup();
        const session = new Session();
        requestSession.mockResolvedValueOnce(session);
        renderer.xr.setSession.mockReturnValueOnce(registering.promise);
        const start = controller.start();
        await vi.waitFor(() => expect(renderer.xr.setSession).toHaveBeenCalledTimes(1));
        await controller.stop();
        expect(states[states.length - 1]?.state).toBe("stopping");
        expect(session.end).not.toHaveBeenCalled();
        registering.resolve();
        await start;

        expect(session.end).toHaveBeenCalledTimes(1);
        expect(states[states.length - 1]?.state).toBe("idle");
        expect(renderer.xr.enabled).toBe(false);
        expect(renderer.domElement.style.display).toBe("");
        expect(bindInput).not.toHaveBeenCalled();
    });

    it("描画器への登録中に自然終了した場合は表示を開始せず、終了済みセッションのアニメーション予約も通常へ戻す", async () => {
        const registering = deferred<void>();
        const { controller, renderer, states, requestSession } = setup();
        const animStop = vi.fn();
        const animSetLoop = vi.fn();
        const animSetContext = vi.fn();
        const animStart = vi.fn();
        const previewLoop = () => {};
        Object.assign(renderer, {
            _animation: {
                stop: animStop,
                setAnimationLoop: animSetLoop,
                setContext: animSetContext,
                start: animStart,
            },
        });
        Object.assign(renderer.xr, {
            isPresenting: false,
            _session: null,
            _currentAnimationLoop: previewLoop,
            _currentAnimationContext: window,
        });
        const session = new Session();
        requestSession.mockResolvedValueOnce(session);
        renderer.xr.setSession.mockImplementationOnce(async () => {
            await registering.promise;
            // Three.js の setSession が自然終了後に isPresenting=true へ戻してしまうレースを模擬する。
            Object.assign(renderer.xr, { isPresenting: true, _session: null });
        });
        const start = controller.start();
        await vi.waitFor(() => expect(renderer.xr.setSession).toHaveBeenCalledTimes(1));
        session.dispatchEvent(new Event("end"));
        expect(states[states.length - 1]?.state).toBe("stopping");
        registering.resolve();
        await start;
        expect(states[states.length - 1]?.state).toBe("recovering");
        expect(renderer.domElement.style.display).toBe("");
        expect(bindInput).not.toHaveBeenCalled();
        expect(session.end).not.toHaveBeenCalled();
        expect((renderer.xr as unknown as { isPresenting: boolean }).isPresenting).toBe(false);
        expect(animSetLoop).toHaveBeenCalledWith(previewLoop);
        expect(animSetContext).toHaveBeenCalledWith(window);
        expect(animStart).toHaveBeenCalledOnce();
    });

    it("登録に失敗するとセッションを解放して開始失敗を通知する", async () => {
        const { controller, renderer, states, requestSession } = setup();
        const session = new Session();
        requestSession.mockResolvedValueOnce(session);
        renderer.xr.setSession.mockRejectedValueOnce(new Error("registration failed"));
        await controller.start();
        expect(session.end).toHaveBeenCalledTimes(1);
        expect(states[states.length - 1]).toMatchObject({
            state: "error",
            code: "session_start_failed",
        });
        expect(renderer.xr.enabled).toBe(false);
    });

    it("終了通知が遅れた場合も描画器の解放まで新しい開始を待つ", async () => {
        const { controller, states, requestSession } = setup();
        const session = new Session();
        session.end.mockResolvedValueOnce();
        requestSession.mockResolvedValueOnce(session);
        await controller.start();
        const stop = controller.stop();
        await controller.start();
        expect(requestSession).toHaveBeenCalledTimes(1);
        expect(states[states.length - 1]?.state).toBe("stopping");
        session.dispatchEvent(new Event("end"));
        await stop;
        expect(states[states.length - 1]?.state).toBe("idle");
        requestSession.mockResolvedValueOnce(new Session());
        await controller.start();
        expect(states[states.length - 1]?.state).toBe("active");
    });

    it("終了に失敗した場合は新規セッションを作らず停止を再試行できる", async () => {
        const { controller, states, requestSession } = setup();
        const session = new Session();
        session.end.mockRejectedValueOnce(new Error("stop failed"));
        requestSession.mockResolvedValueOnce(session);
        await controller.start();
        await controller.stop();
        expect(states[states.length - 1]).toMatchObject({
            state: "error",
            code: "session_stop_failed",
        });
        await controller.start();
        expect(requestSession).toHaveBeenCalledTimes(1);
        await controller.stop();
        expect(session.end).toHaveBeenCalledTimes(2);
        expect(states[states.length - 1]?.state).toBe("idle");
    });

    it("標準VRセッション進行中はLooking Glassを開始せず、終了後にのみ開始できる", async () => {
        const standardSession = new Session();
        let activeStandardSession: Session | null = standardSession;
        const requestSession = vi.fn<() => Promise<Session>>();
        const isSessionSupported = vi.fn(async () => true);
        vi.stubGlobal("navigator", { xr: { isSessionSupported, requestSession } });
        const states: LookingGlassStateEventDetail[] = [];
        window.addEventListener("sincro:looking-glass-state", (event) => states.push(event.detail));

        const renderer = {
            xr: {
                enabled: true,
                getBaseLayer: mockLayer,
                isPresenting: true,
                getSession: () => activeStandardSession as unknown as XRSession | null, // reason: 標準セッション有無の判定境界だけを模擬する。
                setSession: vi.fn(async (_session: Session) => {}),
            },
            domElement: { style: { display: "" } },
        };
        const controller = new LookingGlassXRController(
            renderer as unknown as LookingGlassXrRenderer,
        );

        await controller.start();
        expect(requestSession).not.toHaveBeenCalled();
        expect(states[states.length - 1]).toMatchObject({
            state: "error",
            code: "session_start_failed",
        });
        expect(isLookingGlassXrSession(standardSession as unknown as XRSession)).toBe(false);

        // 標準 VR 終了後は Looking Glass を開始でき、セッションが識別登録される。
        activeStandardSession = null;
        renderer.xr.isPresenting = false;
        const lgSession = new Session();
        requestSession.mockResolvedValueOnce(lgSession);
        await controller.start();
        expect(states[states.length - 1]?.state).toBe("active");
        expect(isLookingGlassXrSession(lgSession as unknown as XRSession)).toBe(true);
        controller.dispose();
    });

    it("ポリフィル初期化前はVRButtonに介入せず、初期化後はVRButtonも同一の開始・停止制御へ集約する", async () => {
        const docTarget = new EventTarget();
        vi.stubGlobal("document", {
            querySelectorAll: () => [],
            addEventListener: docTarget.addEventListener.bind(docTarget),
            removeEventListener: docTarget.removeEventListener.bind(docTarget),
        });
        const { controller, states, requestSession } = setup();
        const vrButtonClick = vi.fn();
        const dispatchVrClick = () => {
            const event = new Event("click", { cancelable: true });
            Object.defineProperty(event, "target", { value: { id: "VRButton" } });
            const stopSpy = vi.spyOn(event, "stopImmediatePropagation");
            docTarget.dispatchEvent(event);
            if (!event.defaultPrevented) vrButtonClick();
            return { event, stopSpy };
        };

        // ポリフィル初期化前: 標準 VRButton クリックは横取りされない。
        const before = dispatchVrClick();
        expect(before.event.defaultPrevented).toBe(false);
        expect(before.stopSpy).not.toHaveBeenCalled();
        expect(vrButtonClick).toHaveBeenCalledOnce();

        // 一度 Looking Glass を開始してポリフィルを初期化し、停止する。
        const firstSession = new Session();
        requestSession.mockResolvedValueOnce(firstSession);
        await controller.start();
        await controller.stop();
        expect(states[states.length - 1]?.state).toBe("idle");

        // ポリフィル初期化後: VRButton クリックが LookingGlassXRController.start() へ集約される。
        const secondSession = new Session();
        requestSession.mockResolvedValueOnce(secondSession);
        const afterStart = dispatchVrClick();
        expect(afterStart.event.defaultPrevented).toBe(true);
        expect(afterStart.stopSpy).toHaveBeenCalledOnce();
        expect(vrButtonClick).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(states[states.length - 1]?.state).toBe("active"));
        expect(isLookingGlassXrSession(secondSession as unknown as XRSession)).toBe(true);

        // 実行中の VRButton クリックは同一制御の stop() へ集約される。
        const afterStop = dispatchVrClick();
        expect(afterStop.event.defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(states[states.length - 1]?.state).toBe("idle"));
        expect(secondSession.end).toHaveBeenCalledOnce();
        controller.dispose();
    });
});
