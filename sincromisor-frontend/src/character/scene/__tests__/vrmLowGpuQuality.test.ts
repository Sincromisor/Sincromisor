import { type Camera, type Scene, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { VrmAdaptiveQualityPolicy } from "../vrmAdaptiveQuality";
import { VrmFrameRateLimiter } from "../vrmFrameRateLimit";
import { startOrPauseSceneLoop } from "../vrmSceneIdlePause";
import { VrmSceneQualityCoordinator } from "../vrmSceneQualityCoordinator";

describe("VrmFrameRateLimiter", () => {
    it("30fps上限では60Hzのフレーム列を約2フレームに1回へ間引く", () => {
        const limiter = new VrmFrameRateLimiter();
        const renderedTimes: number[] = [];
        // 60Hz (16.67ms 刻み) を 12 フレーム投入する
        for (let i = 0; i < 12; i += 1) {
            const t = i * 16.67;
            if (limiter.shouldRender(t, 30)) {
                renderedTimes.push(t);
            }
        }
        // 0, 2, 4, 6, 8, 10 番目の 6 フレームが描画される（= 30 fps 相当）
        expect(renderedTimes.length).toBe(6);
    });

    it("60Hzの微小ジッター（32.5ms）でも20fpsへ落ちず30fpsを維持する", () => {
        const limiter = new VrmFrameRateLimiter();
        expect(limiter.shouldRender(0, 30)).toBe(true);
        expect(limiter.shouldRender(16.2, 30)).toBe(false);
        expect(limiter.shouldRender(32.5, 30)).toBe(true);
    });

    it("62Hz環境でも長期平均の描画頻度が30fpsを超えない", () => {
        const limiter = new VrmFrameRateLimiter();
        let renderedCount = 0;
        // 62Hz（16.129ms刻み）で2秒間（124フレーム）を投入し、長期平均が 30fps 以下に収まることを確認する。
        const stepMs = 1000 / 62;
        for (let i = 0; i < 124; i += 1) {
            if (limiter.shouldRender(i * stepMs, 30)) {
                renderedCount += 1;
            }
        }
        expect(renderedCount).toBeLessThanOrEqual(60);
        expect(renderedCount).toBeGreaterThanOrEqual(58);
    });

    it("maxFps未指定時は全フレームを描画する", () => {
        const limiter = new VrmFrameRateLimiter();
        expect(limiter.shouldRender(0, undefined)).toBe(true);
        expect(limiter.shouldRender(8, undefined)).toBe(true);
        expect(limiter.shouldRender(16, undefined)).toBe(true);
    });
});

describe("VRM省GPU描画プリセットとOBS・XR契約", () => {
    it("low-gpu選択で30fps上限・低解像度・輪郭省略・落ち影無効が一括適用される", () => {
        const appliedResolution: number[] = [];
        const appliedShadows: boolean[] = [];
        const coordinator = new VrmSceneQualityCoordinator({
            autoEnabled: true,
            isObsBrowser: false,
            sceneUsesUpperBodyShadows: () => true,
            applyResolutionScale: (scale) => appliedResolution.push(scale),
            applyUpperBodyShadowsAllowed: (allowed) => appliedShadows.push(allowed),
        });

        coordinator.setQualityMode("low-gpu");
        const snap = coordinator.getSnapshot();
        expect(snap.mode).toBe("low-gpu");
        expect(snap.effectiveTier).toBe("low-gpu");
        expect(snap.resolutionScale).toBe(0.7);
        expect(snap.omitSecondaryOutlines).toBe(true);
        expect(snap.allowUpperBodyShadows).toBe(false);
        expect(snap.maxFps).toBe(30);
        expect(coordinator.getTargetMaxFps()).toBe(30);
        expect(appliedResolution[appliedResolution.length - 1]).toBe(0.7);
        expect(appliedShadows[appliedShadows.length - 1]).toBe(false);
    });

    it("applySettingsQualityPresetは同値の再適用で自動品質や手動設定をリセットしない", () => {
        const applyScale = vi.fn();
        const coordinator = new VrmSceneQualityCoordinator({
            autoEnabled: true,
            isObsBrowser: false,
            sceneUsesUpperBodyShadows: () => true,
            applyResolutionScale: applyScale,
            applyUpperBodyShadowsAllowed: () => {},
        });
        coordinator.applySettingsQualityPreset("auto");
        applyScale.mockClear();
        coordinator.setManualResolutionScale(0.8);
        // 同じプリセット値での再同期（他設定変更や時計更新）では何もしない。
        coordinator.applySettingsQualityPreset("auto");
        expect(coordinator.getEffectiveResolutionScale()).toBe(0.8);
        expect(applyScale).not.toHaveBeenCalled();

        coordinator.applySettingsQualityPreset("low-gpu");
        expect(coordinator.getSnapshot().effectiveTier).toBe("low-gpu");
        expect(applyScale).toHaveBeenCalledWith(0.7);
    });

    it("OBSブラウザーソースおよびOBS透過シーンではlow-gpu指定でもfull固定・FPS無制限を維持する", () => {
        const obsBrowserCoordinator = new VrmSceneQualityCoordinator({
            autoEnabled: true,
            isObsBrowser: true,
            sceneUsesUpperBodyShadows: () => true,
            applyResolutionScale: () => {},
            applyUpperBodyShadowsAllowed: () => {},
        });
        obsBrowserCoordinator.setQualityMode("low-gpu");
        expect(obsBrowserCoordinator.getSnapshot().effectiveTier).toBe("full");
        expect(obsBrowserCoordinator.getSnapshot().resolutionScale).toBe(1.0);
        expect(obsBrowserCoordinator.getSnapshot().allowUpperBodyShadows).toBe(true);
        expect(obsBrowserCoordinator.getTargetMaxFps()).toBeUndefined();

        const normalCoordinator = new VrmSceneQualityCoordinator({
            autoEnabled: true,
            isObsBrowser: false,
            sceneUsesUpperBodyShadows: () => true,
            applyResolutionScale: () => {},
            applyUpperBodyShadowsAllowed: () => {},
        });
        normalCoordinator.setQualityMode("low-gpu");
        expect(normalCoordinator.getTargetMaxFps()).toBe(30);
        normalCoordinator.onConversationSceneChanged(true);
        expect(normalCoordinator.getSnapshot().effectiveTier).toBe("full");
        expect(normalCoordinator.getSnapshot().obsLocked).toBe(true);
        expect(normalCoordinator.getTargetMaxFps()).toBeUndefined();
    });

    it("autoモードの自動品質低下はlow-gpu（30fps制限）へは遷移しない", () => {
        const policy = new VrmAdaptiveQualityPolicy({
            isObsBrowser: false,
            autoEnabled: true,
            config: {
                warmupMs: 0,
                warmupFrames: 0,
                evaluationWindowMs: 100,
                downgradeHoldMs: 100,
                downgradeThresholdMs: 25,
            },
        });
        const caps = { hasReducibleOutlines: true, sceneUsesUpperBodyShadows: true };
        for (let t = 0; t <= 4000; t += 40) {
            policy.recordFrame(t, caps);
        }
        expect(policy.getEffectiveProfile().tier).toBe("reduced-shadows");
        expect(policy.getEffectiveProfile().maxFps).toBeUndefined();
    });

    it("startOrPauseSceneLoopはlow-gpu時に30fps間引きを行い、XR提示中は間引かない", () => {
        let loopCb: ((time: number) => void) | undefined;
        const renderer = {
            domElement: {} as HTMLCanvasElement, // reason: 単体試験で実DOMキャンバスを生成せず描画ループ間引きだけを検証する
            shadowMap: { enabled: false },
            outputColorSpace: "srgb",
            setSize: vi.fn(),
            setPixelRatio: vi.fn(),
            xr: { enabled: false, isPresenting: false },
            setAnimationLoop: vi.fn((cb: ((time: number) => void) | null) => {
                loopCb = cb ?? undefined;
            }),
            render: vi.fn(),
        };
        const renderFrame = vi.fn();

        startOrPauseSceneLoop({
            characterVisible: true,
            shouldPause: true,
            xrMode: false,
            renderer,
            scene: {} as Scene, // reason: 単体試験では最小のダミーSceneで描画コールバック呼び出し回数だけを検証する
            camera: {} as Camera, // reason: 単体試験では最小のダミーCameraで描画コールバック呼び出し回数だけを検証する
            vrmCharacterManager: { characterPosition: new Vector3() },
            quality: {
                isAutoEvaluating: () => false,
                onAnimationFrame: () => {},
                getTargetMaxFps: () => 30,
            },
            isCurrent: () => true,
            renderFrame,
        });

        // 初回描画分をリセット
        renderFrame.mockClear();
        expect(loopCb).toBeDefined();
        const invokeLoop = (t: number) => {
            loopCb?.(t);
        };
        // 通常表示では 0, 16.67, 33.34, 50.01 の 4 フレーム中 2 フレームだけ描画
        for (const t of [0, 16.67, 33.34, 50.01]) {
            invokeLoop(t);
        }
        expect(renderFrame).toHaveBeenCalledTimes(2);

        // XR 提示中は間引かず全フレーム描画
        renderFrame.mockClear();
        renderer.xr.isPresenting = true;
        for (const t of [100, 111, 122, 133]) {
            invokeLoop(t);
        }
        expect(renderFrame).toHaveBeenCalledTimes(4);
    });
});
