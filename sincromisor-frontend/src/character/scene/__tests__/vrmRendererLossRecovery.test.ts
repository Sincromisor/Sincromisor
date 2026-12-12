import { afterEach, describe, expect, it, vi } from "vitest";
import { SincroAppLifecycleController } from "../../../app/controller/sincroAppLifecycleController";
import { frontendLogger } from "../../../shared/logging/appLogger";
import {
    type LossObservableRenderer,
    type RendererDeviceLossInfo,
    VrmRendererLossController,
    type VrmRendererLossState,
} from "../vrmRendererLossRecovery";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makeRenderer() {
    const dispose = vi.fn();
    const renderer: LossObservableRenderer & { dispose: ReturnType<typeof vi.fn> } = {
        dispose,
    };
    return renderer;
}

function lossInfo(
    api: "WebGL" | "WebGPU",
    message: string,
    reason: string | null = null,
): RendererDeviceLossInfo {
    return { api, message, reason, originalEvent: undefined };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("VrmRendererLossController", () => {
    it("WebGL 2 喪失で webgl/lost を記録し、再構築と再描画再開後にのみ webgl/restored を記録する", async () => {
        const diagSpy = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
        const states: VrmRendererLossState[] = [];
        const events: string[] = [];

        const first = makeRenderer();
        const second = makeRenderer();
        const replacementDeferred = deferred<{
            renderer: ReturnType<typeof makeRenderer>;
            backend: "webgl2";
        }>();

        const controller = new VrmRendererLossController<ReturnType<typeof makeRenderer>>({
            teardownLostRenderer: async () => {
                events.push("teardown");
            },
            createReplacementRenderer: () => replacementDeferred.promise,
            adoptRecoveredRenderer: async () => {
                events.push("adopt");
                // 採用時点ではまだ restored 診断を出さない。
                expect(diagSpy).not.toHaveBeenCalledWith("webgl", "restored");
            },
            onStateChange: (state) => states.push(state),
        });

        controller.bindRenderer(first, "webgl2");
        first.onDeviceLost?.(lossInfo("WebGL", "context lost"));

        await vi.waitFor(() => expect(events).toEqual(["teardown"]));
        expect(diagSpy).toHaveBeenCalledWith("webgl", "lost");
        expect(diagSpy).not.toHaveBeenCalledWith("webgl", "restored");
        expect(states).toEqual([
            { status: "recovering", backend: "webgl2", message: "context lost" },
        ]);

        replacementDeferred.resolve({ renderer: second, backend: "webgl2" });
        await vi.waitFor(() => expect(states).toHaveLength(2));
        expect(events).toEqual(["teardown", "adopt"]);
        expect(diagSpy).toHaveBeenCalledWith("webgl", "restored");
        expect(states[1]).toEqual({ status: "restored", backend: "webgl2" });

        // 交換済みの旧描画器から遅れて届いた喪失通知は現行表示へ影響しない。
        first.onDeviceLost?.(lossInfo("WebGL", "stale lost"));
        expect(events).toEqual(["teardown", "adopt"]);
        expect(diagSpy).toHaveBeenCalledTimes(2);
    });

    it("模擬した WebGPU デバイス喪失では render/lost と render/restored を使い、意図的破棄は喪失扱いしない", async () => {
        const diagSpy = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
        const states: VrmRendererLossState[] = [];
        const first = makeRenderer();
        const second = makeRenderer();

        const controller = new VrmRendererLossController<ReturnType<typeof makeRenderer>>({
            teardownLostRenderer: async () => {},
            createReplacementRenderer: async () => ({ renderer: second, backend: "webgpu" }),
            adoptRecoveredRenderer: async (renderer, backend) => {
                controller.bindRenderer(renderer, backend);
            },
            onStateChange: (state) => states.push(state),
        });

        controller.bindRenderer(first, "webgpu");
        // WebGPU の意図的破棄（reason: "destroyed"）は喪失と誤認しない。
        first.onDeviceLost?.(lossInfo("WebGPU", "destroyed", "destroyed"));
        expect(diagSpy).not.toHaveBeenCalled();

        // 予期しない喪失では render/lost -> render/restored を記録する。
        first.onDeviceLost?.(lossInfo("WebGPU", "gpu reset", "unknown"));
        await vi.waitFor(() => expect(states[states.length - 1]?.status).toBe("restored"));
        expect(diagSpy).toHaveBeenNthCalledWith(1, "render", "lost");
        expect(diagSpy).toHaveBeenNthCalledWith(2, "render", "restored");

        // 通常の dispose() 後に届いた喪失通知も無視する。
        controller.dispose();
        second.onDeviceLost?.(lossInfo("WebGPU", "late after dispose", "unknown"));
        expect(diagSpy).toHaveBeenCalledTimes(2);
    });

    it("再準備中に破棄された場合は後着した候補描画器を解放し、restored を記録しない", async () => {
        const diagSpy = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
        const first = makeRenderer();
        const lateCandidate = makeRenderer();
        const replacementDeferred = deferred<{
            renderer: ReturnType<typeof makeRenderer>;
            backend: "webgl2";
        }>();
        const adopt = vi.fn(async () => {});

        const controller = new VrmRendererLossController<ReturnType<typeof makeRenderer>>({
            teardownLostRenderer: async () => {},
            createReplacementRenderer: () => replacementDeferred.promise,
            adoptRecoveredRenderer: adopt,
        });

        controller.bindRenderer(first, "webgl2");
        first.onDeviceLost?.(lossInfo("WebGL", "lost"));
        await vi.waitFor(() => expect(controller.isRecovering()).toBe(true));

        controller.dispose();
        replacementDeferred.resolve({ renderer: lateCandidate, backend: "webgl2" });
        await vi.waitFor(() => expect(lateCandidate.dispose).toHaveBeenCalledOnce());
        expect(adopt).not.toHaveBeenCalled();
        expect(diagSpy).toHaveBeenCalledWith("webgl", "lost");
        expect(diagSpy).not.toHaveBeenCalledWith("webgl", "restored");
    });

    it("自動復旧に失敗しても restored を記録せず、稼働中の体験を止めずに描画だけを再試行できる", async () => {
        const diagSpy = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "error").mockImplementation(() => {});
        const states: VrmRendererLossState[] = [];
        const first = makeRenderer();
        const recovered = makeRenderer();
        let attempt = 0;

        const controller = new VrmRendererLossController<ReturnType<typeof makeRenderer>>({
            teardownLostRenderer: async () => {},
            createReplacementRenderer: async () => {
                attempt += 1;
                if (attempt === 1) throw new Error("gpu still busy");
                return { renderer: recovered, backend: "webgl2" };
            },
            adoptRecoveredRenderer: async () => {},
            onStateChange: (state) => states.push(state),
        });

        controller.bindRenderer(first, "webgl2");
        first.onDeviceLost?.(lossInfo("WebGL", "context lost"));
        await vi.waitFor(() => expect(controller.needsRecovery()).toBe(true));
        expect(diagSpy).toHaveBeenCalledWith("webgl", "lost");
        expect(diagSpy).not.toHaveBeenCalledWith("webgl", "restored");
        expect(states[states.length - 1]).toEqual({
            status: "failed",
            backend: "webgl2",
            message: "gpu still busy",
        });

        // 稼働中の SincroAppLifecycleController 経由で start() が呼ばれても、機器・RTCを再起動せず描画だけ再試行する。
        const coreStart = vi.fn();
        const lifecycle = new SincroAppLifecycleController({
            core: {
                start: coreStart,
                retryRTC: vi.fn(),
                retryAudioInput: vi.fn(),
                stopRTC: vi.fn(),
                endExperience: vi.fn(),
            } as unknown as ConstructorParameters<typeof SincroAppLifecycleController>[0]["core"], // reason: 稼働中再試行の境界だけ検証する最小スタブ。
            calibration: {
                start: vi.fn(() => () => {}),
                cancel: vi.fn(),
            } as unknown as ConstructorParameters<
                typeof SincroAppLifecycleController
            >[0]["calibration"], // reason: 同上。
            getSettings: () =>
                ({
                    talkMode: "chat",
                    enableTalk: false,
                    enableInspector: false,
                    enableVR: false,
                }) as ReturnType<
                    ConstructorParameters<typeof SincroAppLifecycleController>[0]["getSettings"]
                >, // reason: 同上。
            isReleased: () => false,
            emitEvent: vi.fn(),
            emitConnectionState: vi.fn(),
        });
        lifecycle.state = "running";
        let retryPromise: Promise<boolean> | undefined;
        lifecycle.setStartHooks({
            retryRender: () => {
                if (!controller.needsRecovery()) return false;
                retryPromise = controller.retryRecovery();
                return true;
            },
        });

        lifecycle.start();
        expect(coreStart).not.toHaveBeenCalled();
        expect(retryPromise).toBeDefined();
        expect(await retryPromise).toBe(true);
        expect(controller.needsRecovery()).toBe(false);
        expect(diagSpy).toHaveBeenCalledWith("webgl", "restored");
    });
});
