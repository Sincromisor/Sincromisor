import { Vector2 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultFaceMotionSnapshot } from "../../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import { createDefaultBehaviorPoseMotionSnapshot } from "../../behavior/characterBehaviorSnapshots";
import { CharacterBehaviorState } from "../../behavior/characterBehaviorState";
import {
    computePercentile,
    readRendererFrameStats,
    runMeasuredRenderFrame,
    summarizeSamples,
    VrmRenderMetricsCollector,
} from "../vrmRenderMetrics";
import { installVrmRenderMetricsWindowApi } from "../vrmRenderMetricsWindowApi";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("vrmRenderMetrics", () => {
    it("中央値・95・99パーセンタイルと区間リセットを正確に集計する", () => {
        const samples = Array.from({ length: 100 }, (_, index) => index + 1);
        expect(computePercentile(samples, 50)).toBeCloseTo(50.5, 5);
        expect(computePercentile(samples, 95)).toBeCloseTo(95.05, 5);
        expect(computePercentile(samples, 99)).toBeCloseTo(99.01, 5);

        const summary = summarizeSamples([30, 10, 20, 40, 50]);
        expect(summary).toEqual({
            sampleCount: 5,
            median: 30,
            p95: 48,
            p99: 49.6,
            mean: 30,
            min: 10,
            max: 50,
        });
        expect(summarizeSamples([])).toBeUndefined();
    });

    it("計測未有効時は記録せず、有効化後は定常区間と同一入力の非重複遅延を集計する", () => {
        const nowSpy = vi.spyOn(performance, "now").mockReturnValue(90);
        const collector = new VrmRenderMetricsCollector();
        collector.recordFrame({
            frameStartedAtMs: 0,
            sceneUpdateMs: 1,
            characterUpdateMs: 2,
            renderSubmitMs: 3,
            renderFinishedAtMs: 6,
            backend: "webgl2",
            drawCalls: 18,
            triangles: 68000,
            drawingBufferWidth: 1280,
            drawingBufferHeight: 720,
            pixelRatio: 1,
        });
        expect(collector.getSnapshot().frameCount).toBe(0);

        collector.start();
        const staleInput = { key: "clock:pose:0", receivedAtPerformanceMs: 85 };
        const input1 = { key: "clock:pose:1", receivedAtPerformanceMs: 95 };
        const input2 = { key: "behavior:telop:2", receivedAtPerformanceMs: 120 };
        // 区間開始(90ms)より前に受領された古い入力は遅延へ計上しない。
        collector.recordFrame({
            frameStartedAtMs: 92,
            sceneUpdateMs: 0.5,
            characterUpdateMs: 2.0,
            renderSubmitMs: 1.5,
            renderFinishedAtMs: 96,
            backend: "webgl2",
            drawCalls: 18,
            triangles: 68692,
            drawingBufferWidth: 1280,
            drawingBufferHeight: 720,
            pixelRatio: 2,
            liveInput: staleInput,
        });
        expect(collector.getSnapshot().inputToRenderDelayMs).toBeUndefined();

        nowSpy.mockReturnValue(90);
        collector.reset();
        collector.recordFrame({
            frameStartedAtMs: 100,
            sceneUpdateMs: 0.5,
            characterUpdateMs: 2.0,
            renderSubmitMs: 1.5,
            renderFinishedAtMs: 104,
            backend: "webgl2",
            drawCalls: 18,
            triangles: 68692,
            drawingBufferWidth: 1280,
            drawingBufferHeight: 720,
            pixelRatio: 2,
            liveInput: input1,
        });
        // 同じ input1 の再描画では遅延を重複計上しない。
        collector.recordFrame({
            frameStartedAtMs: 116.5,
            sceneUpdateMs: 0.4,
            characterUpdateMs: 1.8,
            renderSubmitMs: 1.2,
            renderFinishedAtMs: 119.9,
            backend: "webgl2",
            drawCalls: 18,
            triangles: 68692,
            drawingBufferWidth: 1280,
            drawingBufferHeight: 720,
            pixelRatio: 2,
            liveInput: input1,
        });
        collector.recordFrame({
            frameStartedAtMs: 133.5,
            sceneUpdateMs: 0.6,
            characterUpdateMs: 2.2,
            renderSubmitMs: 1.8,
            renderFinishedAtMs: 138.1,
            backend: "webgl2",
            drawCalls: 19,
            triangles: 70000,
            drawingBufferWidth: 1280,
            drawingBufferHeight: 720,
            pixelRatio: 2,
            liveInput: input2,
        });

        const snapshot = collector.getSnapshot();
        expect(snapshot.enabled).toBe(true);
        expect(snapshot.backend).toBe("webgl2");
        expect(snapshot.frameCount).toBe(3);
        expect(snapshot.frameIntervalMs?.sampleCount).toBe(2);
        expect(snapshot.frameIntervalMs?.median).toBeCloseTo(16.75, 5);
        expect(snapshot.sceneUpdateMs?.median).toBeCloseTo(0.5, 5);
        expect(snapshot.characterUpdateMs?.median).toBeCloseTo(2.0, 5);
        expect(snapshot.renderSubmitMs?.median).toBeCloseTo(1.5, 5);
        expect(snapshot.inputToRenderDelayMs?.sampleCount).toBe(2);
        expect(snapshot.inputToRenderDelayMs?.min).toBeCloseTo(9, 5);
        expect(snapshot.inputToRenderDelayMs?.max).toBeCloseTo(18.1, 5);
        expect(snapshot.drawCalls).toBe(19);
        expect(snapshot.triangles).toBe(70000);
        expect(snapshot.internalPixels).toBe(1280 * 720);
        expect(snapshot.pixelRatio).toBe(2);

        collector.stop();
        expect(collector.getSnapshot().enabled).toBe(false);
        expect(collector.getSnapshot().frameCount).toBe(3);

        collector.reset();
        expect(collector.getSnapshot().frameCount).toBe(0);
        expect(collector.getSnapshot().frameIntervalMs).toBeUndefined();
    });

    it("WebGLRenderer と WebGPURenderer の双方から統計とバックエンド種別を読み取る", () => {
        const webglStats = readRendererFrameStats({
            info: { render: { calls: 18, triangles: 68692 } },
            getPixelRatio: () => 1.5,
            getDrawingBufferSize: (target) => target.set(1920, 1080),
            getContext: () => ({ drawElementsInstanced: () => {} }),
        });
        expect(webglStats).toEqual({
            backend: "webgl2",
            drawCalls: 18,
            triangles: 68692,
            drawingBufferWidth: 1920,
            drawingBufferHeight: 1080,
            pixelRatio: 1.5,
        });

        const webgpuStats = readRendererFrameStats({
            info: { render: { calls: 999, drawCalls: 19, triangles: 68693 } },
            getPixelRatio: () => 2,
            getDrawingBufferSize: (target) => target.set(2560, 1440),
            backend: { isWebGPUBackend: true },
        });
        expect(webgpuStats).toEqual({
            backend: "webgpu",
            drawCalls: 19,
            triangles: 68693,
            drawingBufferWidth: 2560,
            drawingBufferHeight: 1440,
            pixelRatio: 2,
        });
    });

    it("runMeasuredRenderFrame は未有効時に performance.now を呼ばず、有効時は3区間のCPU時間を記録する", () => {
        let nowMs = 995;
        const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
        const collector = new VrmRenderMetricsCollector();
        const order: string[] = [];
        const renderer = {
            info: { render: { calls: 12, triangles: 35000 } },
            getPixelRatio: () => 1,
            getDrawingBufferSize: (target: Vector2) => target.set(800, 600),
            getContext: () => ({ drawElementsInstanced: () => {} }),
        };
        const buffer = new Vector2();

        runMeasuredRenderFrame({
            collector,
            renderer,
            bufferSizeTarget: buffer,
            updateScene: () => order.push("scene"),
            updateCharacter: () => order.push("character"),
            render: () => order.push("render"),
            readLiveInput: () => undefined,
        });
        expect(order).toEqual(["scene", "character", "render"]);
        expect(nowSpy).not.toHaveBeenCalled();

        collector.start();
        nowMs = 1000;
        runMeasuredRenderFrame({
            collector,
            renderer,
            bufferSizeTarget: buffer,
            updateScene: () => {
                nowMs += 0.5;
            },
            updateCharacter: () => {
                nowMs += 2.5;
            },
            render: () => {
                nowMs += 1.0;
            },
            readLiveInput: () => ({ key: "behavior:telop:1", receivedAtPerformanceMs: 998 }),
        });
        const snapshot = collector.getSnapshot();
        expect(snapshot.sceneUpdateMs?.median).toBeCloseTo(0.5, 5);
        expect(snapshot.characterUpdateMs?.median).toBeCloseTo(2.5, 5);
        expect(snapshot.renderSubmitMs?.median).toBeCloseTo(1.0, 5);
        expect(snapshot.inputToRenderDelayMs?.median).toBeCloseTo(6.0, 5);
    });

    it("CharacterBehaviorState はライブ入力受領時刻を記録し、再生時刻はライブ計測から除外する", () => {
        const state = CharacterBehaviorState.getManager();
        state.motionClock.reset();
        state.applyFaceMotion(createDefaultFaceMotionSnapshot(), 500, 1234.5);
        expect(state.latestLiveInputTiming()?.receivedAtPerformanceMs).toBe(1234.5);

        const poseSnapshot = {
            ...createDefaultBehaviorPoseMotionSnapshot(),
            trackingEnabled: true,
            detected: true,
            confidence: 0.9,
            degradedToFaceOnly: false,
            lastUpdatedAtMs: 50,
        };
        state.applyPoseMotion(poseSnapshot, 1250, {
            mediaTimeMs: 50,
            receivedAtPerformanceMs: 1250,
        });
        expect(state.latestLiveInputTiming()?.receivedAtPerformanceMs).toBe(1250);

        state.applyPoseMotion(poseSnapshot, 50, "replay");
        expect(state.latestLiveInputTiming()).toBeUndefined();
        state.motionClock.reset();
    });

    it("ウィンドウAPIの登録と解除を安全に制御する", () => {
        const fakeWindow: { __SINCRO_VRM_RENDER_METRICS__?: unknown } = {};
        vi.stubGlobal("window", fakeWindow);
        const collector = new VrmRenderMetricsCollector();
        const uninstall = installVrmRenderMetricsWindowApi(collector);
        expect(fakeWindow.__SINCRO_VRM_RENDER_METRICS__).toBeDefined();
        uninstall();
        expect(fakeWindow.__SINCRO_VRM_RENDER_METRICS__).toBeUndefined();
    });
});
