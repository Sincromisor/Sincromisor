import type { WebGLRenderer } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LookingGlassStateEventDetail } from "../lookingGlassWebXrState";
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

function setup() {
    const requestSession = vi.fn<() => Promise<Session>>();
    const isSessionSupported = vi.fn(async () => true);
    vi.stubGlobal("navigator", { xr: { isSessionSupported, requestSession } });

    const states: LookingGlassStateEventDetail[] = [];
    window.addEventListener("sincro:looking-glass-state", (event) => states.push(event.detail));
    const renderer = {
        xr: { enabled: false, setSession: vi.fn(async (_session: Session) => {}) },
        domElement: { style: { display: "" } },
    };
    // reason: Three.jsの描画器とXRセッション取得境界だけを置き換え、開始・停止の実装はそのまま使う。
    const controller = new LookingGlassXRController(renderer as unknown as WebGLRenderer);
    return { controller, renderer, states, requestSession, isSessionSupported };
}

describe("Looking Glassの開始と停止", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal("window", new EventTarget());
        vi.stubGlobal("document", { querySelectorAll: () => [] });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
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

    it("描画器への登録中に自然終了した場合は表示を開始しない", async () => {
        const registering = deferred<void>();
        const { controller, renderer, states, requestSession } = setup();
        const session = new Session();
        requestSession.mockResolvedValueOnce(session);
        renderer.xr.setSession.mockReturnValueOnce(registering.promise);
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
});
