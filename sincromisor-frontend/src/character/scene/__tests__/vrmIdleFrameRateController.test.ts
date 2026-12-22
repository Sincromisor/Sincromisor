import { type Camera, type Scene, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { markLookingGlassXrSession } from "../../lookingGlass/lookingGlassXrBaseLayer";
import {
    attachIdleActivityListeners,
    DEFAULT_IDLE_FPS_GRACE_MS,
    DEFAULT_IDLE_THROTTLED_FPS,
    type VrmIdleBehaviorSample,
    VrmIdleFrameRateController,
} from "../vrmIdleFrameRateController";
import { startOrPauseSceneLoop } from "../vrmSceneIdlePause";
import { VrmSceneQualityCoordinator } from "../vrmSceneQualityCoordinator";

function createIdleBehavior(overrides?: Partial<VrmIdleBehaviorSample>): VrmIdleBehaviorSample {
    return {
        talkMode: "chat",
        interactionState: "idle",
        aiSpeaking: false,
        audioLipSyncSpeaking: false,
        userSpeaking: false,
        thinking: false,
        neutralTransition: false,
        faceMotionDetected: false,
        poseMotionDetected: false,
        gazeDetected: false,
        gazeTargetX: 0,
        gazeTargetY: 0,
        expressionCode: undefined,
        beatId: 0,
        ...overrides,
    };
}

function createCameraPose(x = 0, y = 1.45, z = 1.2) {
    return {
        position: { x, y, z },
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
    };
}

describe("VrmIdleFrameRateController", () => {
    it("静止状態が猶予時間（3000ms）以上続くと15fpsへ降下し、活動検知で即座に復帰する", () => {
        const controller = new VrmIdleFrameRateController();
        const camera = createCameraPose();
        const idle = createIdleBehavior();

        // 0ms〜2999msは通常レートを維持
        expect(
            controller.evaluate({
                nowMs: 0,
                baseTargetMaxFps: undefined,
                bypass: false,
                camera,
                behavior: idle,
            }),
        ).toEqual({ effectiveMaxFps: undefined, idleThrottled: false, exitedIdle: false });

        expect(
            controller.evaluate({
                nowMs: DEFAULT_IDLE_FPS_GRACE_MS - 1,
                baseTargetMaxFps: undefined,
                bypass: false,
                camera,
                behavior: idle,
            }),
        ).toEqual({ effectiveMaxFps: undefined, idleThrottled: false, exitedIdle: false });

        // 3000ms到達で15fps待機へ移行
        expect(
            controller.evaluate({
                nowMs: DEFAULT_IDLE_FPS_GRACE_MS,
                baseTargetMaxFps: undefined,
                bypass: false,
                camera,
                behavior: idle,
            }),
        ).toEqual({
            effectiveMaxFps: DEFAULT_IDLE_THROTTLED_FPS,
            idleThrottled: true,
            exitedIdle: false,
        });

        // low-gpu（30fps）でも静止待機中は15fpsへ降下する
        expect(
            controller.evaluate({
                nowMs: DEFAULT_IDLE_FPS_GRACE_MS + 200,
                baseTargetMaxFps: 30,
                bypass: false,
                camera,
                behavior: idle,
            }),
        ).toEqual({
            effectiveMaxFps: DEFAULT_IDLE_THROTTLED_FPS,
            idleThrottled: true,
            exitedIdle: false,
        });

        // 発話検知で即座に通常レートへ戻り exitedIdle=true になる
        expect(
            controller.evaluate({
                nowMs: DEFAULT_IDLE_FPS_GRACE_MS + 250,
                baseTargetMaxFps: 30,
                bypass: false,
                camera,
                behavior: createIdleBehavior({ aiSpeaking: true, interactionState: "ai_speaking" }),
            }),
        ).toEqual({ effectiveMaxFps: 30, idleThrottled: false, exitedIdle: true });
    });

    it("リップシンク・表情変化・トラッキング・視線移動・カメラ操作・外部操作で即時復帰する", () => {
        const cases: Array<{
            name: string;
            trigger: (controller: VrmIdleFrameRateController) => {
                camera?: ReturnType<typeof createCameraPose>;
                behavior?: VrmIdleBehaviorSample;
            };
        }> = [
            {
                name: "翻訳音声リップシンク",
                trigger: () => ({ behavior: createIdleBehavior({ audioLipSyncSpeaking: true }) }),
            },
            {
                name: "利用者発話VAD",
                trigger: () => ({ behavior: createIdleBehavior({ userSpeaking: true }) }),
            },
            {
                name: "表情コード変化",
                trigger: () => ({ behavior: createIdleBehavior({ expressionCode: 2 }) }),
            },
            {
                name: "顔トラッキング検出",
                trigger: () => ({ behavior: createIdleBehavior({ faceMotionDetected: true }) }),
            },
            {
                name: "姿勢トラッキング検出",
                trigger: () => ({ behavior: createIdleBehavior({ poseMotionDetected: true }) }),
            },
            {
                name: "カメラ移動",
                trigger: () => ({ camera: createCameraPose(0.05, 1.45, 1.2) }),
            },
            {
                name: "外部ポインター操作",
                trigger: (controller) => {
                    controller.markActive();
                    return {};
                },
            },
        ];

        for (const testCase of cases) {
            const controller = new VrmIdleFrameRateController({ idleGraceMs: 1000 });
            const baseCam = createCameraPose();
            const baseBehavior = createIdleBehavior();
            controller.evaluate({
                nowMs: 0,
                baseTargetMaxFps: undefined,
                bypass: false,
                camera: baseCam,
                behavior: baseBehavior,
            });
            const throttled = controller.evaluate({
                nowMs: 1000,
                baseTargetMaxFps: undefined,
                bypass: false,
                camera: baseCam,
                behavior: baseBehavior,
            });
            expect(throttled.idleThrottled, testCase.name).toBe(true);

            const next = testCase.trigger(controller);
            const woke = controller.evaluate({
                nowMs: 1016,
                baseTargetMaxFps: undefined,
                bypass: false,
                camera: next.camera ?? baseCam,
                behavior: next.behavior ?? baseBehavior,
            });
            expect(woke, testCase.name).toEqual({
                effectiveMaxFps: undefined,
                idleThrottled: false,
                exitedIdle: true,
            });
        }
    });

    it("緩やかな視線移動の累積差分を検知して復帰する", () => {
        const controller = new VrmIdleFrameRateController({ idleGraceMs: 1000 });
        const gazeIdle = createIdleBehavior({ gazeDetected: true, gazeTargetX: 0, gazeTargetY: 0 });
        controller.evaluate({
            nowMs: 0,
            baseTargetMaxFps: undefined,
            bypass: false,
            behavior: gazeIdle,
        });
        expect(
            controller.evaluate({
                nowMs: 1000,
                baseTargetMaxFps: undefined,
                bypass: false,
                behavior: gazeIdle,
            }).idleThrottled,
        ).toBe(true);

        // 0.008 ずつ2回動くと基準 0 からの差が 0.016 (> 0.015) となり復帰する
        expect(
            controller.evaluate({
                nowMs: 1066,
                baseTargetMaxFps: undefined,
                bypass: false,
                behavior: createIdleBehavior({ gazeDetected: true, gazeTargetX: 0.008 }),
            }).idleThrottled,
        ).toBe(true);
        expect(
            controller.evaluate({
                nowMs: 1132,
                baseTargetMaxFps: undefined,
                bypass: false,
                behavior: createIdleBehavior({ gazeDetected: true, gazeTargetX: 0.016 }),
            }),
        ).toEqual({ effectiveMaxFps: undefined, idleThrottled: false, exitedIdle: true });
    });

    it("attachIdleActivityListenersはドラッグ・ホイールを検知し、単なるマウスホバーは無視する", () => {
        const target = new EventTarget();
        const onActivity = vi.fn();
        const cleanup = attachIdleActivityListeners(target, onActivity);

        const hoverEvent = new Event("pointermove") as Event & {
            pointerType?: string;
            buttons?: number;
        };
        hoverEvent.pointerType = "mouse";
        hoverEvent.buttons = 0;
        target.dispatchEvent(hoverEvent);
        expect(onActivity).not.toHaveBeenCalled();

        const dragEvent = new Event("pointermove") as Event & {
            pointerType?: string;
            buttons?: number;
        };
        dragEvent.pointerType = "mouse";
        dragEvent.buttons = 1;
        target.dispatchEvent(dragEvent);
        target.dispatchEvent(new Event("wheel"));
        target.dispatchEvent(new Event("pointerdown"));
        expect(onActivity).toHaveBeenCalledTimes(3);

        cleanup();
        target.dispatchEvent(new Event("pointerdown"));
        expect(onActivity).toHaveBeenCalledTimes(3);
    });
});

describe("VrmSceneQualityCoordinator と startOrPauseSceneLoop の静止可変FPS連携", () => {
    function createLoopHarness(options: {
        isObsBrowser?: boolean;
        idleThrottleEnabled?: boolean;
        xrMode?: boolean;
        lookingGlassSession?: boolean;
        readBehaviorSample?: (nowMs: number) => VrmIdleBehaviorSample;
    }) {
        let loopCb: ((time: number) => void) | undefined;
        let activeBehavior = createIdleBehavior();
        const interactionTarget = new EventTarget();
        const coordinator = new VrmSceneQualityCoordinator({
            autoEnabled: true,
            isObsBrowser: options.isObsBrowser ?? false,
            idleThrottleEnabled: options.idleThrottleEnabled ?? true,
            idleGraceMs: 3000,
            idleFps: 15,
            interactionTarget,
            readBehaviorSample: options.readBehaviorSample ?? (() => activeBehavior),
            sceneUsesUpperBodyShadows: () => true,
            applyResolutionScale: () => {},
            applyUpperBodyShadowsAllowed: () => {},
        });
        let xrSession: XRSession | null = options.lookingGlassSession
            ? ({ environmentBlendMode: "opaque", renderState: {} } as unknown as XRSession)
            : null;
        if (xrSession && options.lookingGlassSession) {
            markLookingGlassXrSession(xrSession);
        }
        const renderer = {
            domElement: {} as HTMLCanvasElement, // reason: 単体試験で実DOMキャンバスを生成せず描画ループ間引きだけを検証する
            shadowMap: { enabled: false },
            outputColorSpace: "srgb",
            setSize: vi.fn(),
            setPixelRatio: vi.fn(),
            xr: {
                enabled: false,
                isPresenting: false,
                getSession: () => xrSession,
            },
            setAnimationLoop: vi.fn((cb: ((time: number) => void) | null) => {
                loopCb = cb ?? undefined;
            }),
            render: vi.fn(),
        };
        let renderedCount = 0;
        const renderFrame = vi.fn((onFrameStart?: (ms: number) => void) => {
            renderedCount += 1;
            onFrameStart?.(currentTimeMs);
        });
        let currentTimeMs = 0;

        startOrPauseSceneLoop({
            characterVisible: true,
            shouldPause: true,
            xrMode: options.xrMode ?? false,
            renderer,
            scene: {} as Scene, // reason: 単体試験用の最小Scene
            camera: createCameraPose() as unknown as Camera, // reason: 姿勢比較に必要なposition/quaternionだけを持つ最小Camera
            vrmCharacterManager: { characterPosition: new Vector3() },
            quality: coordinator,
            isCurrent: () => true,
            renderFrame,
        });
        renderedCount = 0;
        renderFrame.mockClear();

        return {
            coordinator,
            renderer,
            interactionTarget,
            renderFrame,
            setXrSession: (session: XRSession | null) => {
                xrSession = session;
            },
            getRenderedCount: () => renderedCount,
            resetRenderedCount: () => {
                renderedCount = 0;
                renderFrame.mockClear();
            },
            setBehavior: (next: VrmIdleBehaviorSample) => {
                activeBehavior = next;
            },
            tick: (tMs: number) => {
                currentTimeMs = tMs;
                loopCb?.(tMs);
            },
        };
    }

    it("autoモードの静止待機15fps間引きで描画回数を抑えつつ、VrmAdaptiveQualityPolicyが品質降格しない", () => {
        const harness = createLoopHarness({});

        // 0ms〜3000ms未満: 60Hzで通常描画（約180フレーム）
        for (let i = 0; i < 180; i += 1) {
            harness.tick(i * (1000 / 60));
        }
        expect(harness.getRenderedCount()).toBe(180);
        expect(harness.coordinator.getSnapshot().effectiveTier).toBe("full");

        // 3000ms〜9000ms（6秒間の静止待機）: 60Hz rAF 360回に対し約15fps（約90回）へ間引かれる
        harness.resetRenderedCount();
        for (let i = 180; i < 540; i += 1) {
            harness.tick(i * (1000 / 60));
        }
        expect(harness.getRenderedCount()).toBeGreaterThanOrEqual(88);
        expect(harness.getRenderedCount()).toBeLessThanOrEqual(93);
        // 66.7ms間隔を6秒続けても GPU フレーム落ちと誤認されず full のまま維持される
        expect(harness.coordinator.getSnapshot().effectiveTier).toBe("full");

        // 発話開始の瞬間の次フレームで即時描画され、そのまま60Hzへ復帰しても品質降格しない
        harness.resetRenderedCount();
        harness.setBehavior(
            createIdleBehavior({ aiSpeaking: true, interactionState: "ai_speaking" }),
        );
        for (let i = 540; i < 600; i += 1) {
            harness.tick(i * (1000 / 60));
        }
        expect(harness.getRenderedCount()).toBe(60);
        expect(harness.coordinator.getSnapshot().effectiveTier).toBe("full");
        harness.coordinator.dispose();
    });

    it("OBS固定・XRモード・Looking Glass等（idleThrottleEnabled=false）では静止ダウンスロットルを適用しない", () => {
        const obsHarness = createLoopHarness({ isObsBrowser: true });
        for (let i = 0; i < 300; i += 1) {
            obsHarness.tick(i * (1000 / 60));
        }
        expect(obsHarness.getRenderedCount()).toBe(300);
        obsHarness.coordinator.dispose();

        const xrHarness = createLoopHarness({ xrMode: true });
        for (let i = 0; i < 300; i += 1) {
            xrHarness.tick(i * (1000 / 60));
        }
        expect(xrHarness.getRenderedCount()).toBe(300);
        xrHarness.coordinator.dispose();

        const lgHarness = createLoopHarness({ idleThrottleEnabled: false });
        for (let i = 0; i < 300; i += 1) {
            lgHarness.tick(i * (1000 / 60));
        }
        expect(lgHarness.getRenderedCount()).toBe(300);
        lgHarness.coordinator.dispose();

        // OBS透過シーンへ切り替えた場合も静止間引きを即時解除する
        const obsSceneHarness = createLoopHarness({});
        for (let i = 0; i < 240; i += 1) {
            obsSceneHarness.tick(i * (1000 / 60));
        }
        obsSceneHarness.coordinator.onConversationSceneChanged(true);
        obsSceneHarness.resetRenderedCount();
        for (let i = 240; i < 480; i += 1) {
            obsSceneHarness.tick(i * (1000 / 60));
        }
        expect(obsSceneHarness.getRenderedCount()).toBe(240);
        obsSceneHarness.coordinator.dispose();
    });

    it("静止待機中から標準XR提示や登録済みLooking Glassセッションへ遷移すると即時全フレーム描画へ戻る", () => {
        const presentingHarness = createLoopHarness({});
        for (let i = 0; i < 240; i += 1) {
            presentingHarness.tick(i * (1000 / 60));
        }
        presentingHarness.renderer.xr.isPresenting = true;
        presentingHarness.resetRenderedCount();
        for (let i = 240; i < 360; i += 1) {
            presentingHarness.tick(i * (1000 / 60));
        }
        expect(presentingHarness.getRenderedCount()).toBe(120);
        presentingHarness.coordinator.dispose();

        const lgSessionHarness = createLoopHarness({});
        for (let i = 0; i < 240; i += 1) {
            lgSessionHarness.tick(i * (1000 / 60));
        }
        const registeredLgSession = {
            environmentBlendMode: "opaque",
            renderState: {},
        } as unknown as XRSession; // reason: Looking Glass 登録セッション判定の検証用ダミー
        markLookingGlassXrSession(registeredLgSession);
        lgSessionHarness.setXrSession(registeredLgSession);
        lgSessionHarness.resetRenderedCount();
        for (let i = 240; i < 360; i += 1) {
            lgSessionHarness.tick(i * (1000 / 60));
        }
        expect(lgSessionHarness.getRenderedCount()).toBe(120);
        lgSessionHarness.coordinator.dispose();
    });

    it("短時間（1秒未満）の静止待機から復帰する際も明示的に品質評価窓をリセットする", () => {
        const harness = createLoopHarness({});
        const resetSpy = vi.spyOn(harness.coordinator, "resetEvaluation");

        // 0〜3000ms で通常ウォームアップを通過し、3000〜3300ms（300ms間だけ）静止待機へ入る
        for (let i = 0; i < 200; i += 1) {
            harness.tick(i * (1000 / 60));
        }
        expect(resetSpy).not.toHaveBeenCalled();

        // 300ms 未満の短い静止から発話復帰した瞬間に resetEvaluation() が明示呼出しされ、品質降格しない
        harness.setBehavior(
            createIdleBehavior({ aiSpeaking: true, interactionState: "ai_speaking" }),
        );
        harness.tick(200 * (1000 / 60));
        expect(resetSpy).toHaveBeenCalledTimes(1);
        expect(harness.coordinator.getSnapshot().effectiveTier).toBe("full");
        harness.coordinator.dispose();
    });
});
