import { afterEach, expect, it, vi } from "vitest";
import { resolveTrackerRuntimePerformanceProfile } from "../../../features/gaze/trackingRuntime/trackerRuntimePerformanceProfile";
import { MotionDebugApp } from "../motionDebugApp";
import {
    MotionDebugCameraRuntime,
    type MotionDebugCameraRuntimeStart,
} from "../motionDebugCameraRuntime";
import { createFixtureVideoStream } from "../motionDebugVideoSource";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    let reject: (error: unknown) => void = () => {};
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

function streamInput(): MotionDebugCameraRuntimeStart {
    const track = { stop: vi.fn() };
    return {
        source: "camera",
        stream: {
            getTracks: () => [track],
            getVideoTracks: () => [track],
        } as unknown as MediaStream, // reason: 実機境界のみ置き換え、資源解放を観測する。
        performanceProfile: resolveTrackerRuntimePerformanceProfile({
            defaultProfileId: "debug",
        }).profile,
    };
}

/** ページ制御とカメラ所有者は本体を使い、追跡・描画・録画の外部境界だけを差し替える。 */
function createApp() {
    const video = { play: vi.fn().mockResolvedValue(undefined) };
    const camera = new MotionDebugCameraRuntime(video as unknown as HTMLVideoElement);
    const tracker = {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn(),
        resetReliabilityState: vi.fn(),
    };
    const replayRuntime = {
        clearTimer: vi.fn(),
        resetCanonicalState: vi.fn(),
        resetTemporalState: vi.fn(),
        loadRecording: vi.fn().mockResolvedValue({ ok: true }),
        getReplayState: vi.fn().mockReturnValue({ status: "idle" }),
        stopReplay: vi.fn().mockReturnValue({ status: "stopped" }),
    };
    const controls = { setStatus: vi.fn() };
    const app: MotionDebugApp = Object.assign(Object.create(MotionDebugApp.prototype), {
        camera,
        video,
        tracker,
        replayRuntime,
        controls,
        recording: { getState: () => ({ status: "idle" }) },
        behaviorState: {
            setTalkMode: vi.fn(),
            setFaceMotionTrackingEnabled: vi.fn(),
            setPoseMotionTrackingEnabled: vi.fn(),
            applySincroMotionPipelineState: vi.fn(),
            setErrorSource: vi.fn(),
        },
        renderSnapshot: vi.fn(),
        getSnapshot: vi.fn(),
    });
    return { app, camera, tracker, video, controls, replayRuntime };
}

it("カメラ取得待ちの停止後、到着したトラックを解放して追跡を開始しない", async () => {
    const { app, camera, tracker, controls } = createApp();
    const pending = deferred<MotionDebugCameraRuntimeStart>();
    vi.spyOn(camera, "requestCamera").mockReturnValue(pending.promise);
    const start = app.startCamera();
    app.stopCamera();

    const input = streamInput();
    pending.resolve(input);
    await start;
    expect(input.stream.getTracks()[0].stop).toHaveBeenCalledOnce();
    expect(camera.getCameraSource()).toBe("none");
    expect(tracker.start).not.toHaveBeenCalled();
    expect(controls.setStatus).toHaveBeenLastCalledWith("stopped", "停止中");
});

it("旧カメラの後着成功と失敗で、新しいカメラの追跡や表示を変更しない", async () => {
    const { app, camera, tracker, controls } = createApp();
    const old = deferred<MotionDebugCameraRuntimeStart>();
    const failed = deferred<MotionDebugCameraRuntimeStart>();
    const next = streamInput();
    vi.spyOn(camera, "requestCamera")
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(failed.promise)
        .mockResolvedValueOnce(next);
    const first = app.startCamera();
    const second = app.startCamera();
    await app.startCamera();
    const previous = streamInput();
    old.resolve(previous);
    failed.reject(new Error("旧カメラの失敗"));
    await Promise.all([first, second]);

    expect(previous.stream.getTracks()[0].stop).toHaveBeenCalledOnce();
    expect(camera.getActiveStream()).toBe(next.stream);
    expect(next.stream.getTracks()[0].stop).not.toHaveBeenCalled();
    expect(tracker.start).toHaveBeenCalledOnce();
    expect(controls.setStatus).toHaveBeenLastCalledWith("running", "カメラ実行中");
});

it("追跡初期化待ちに停止した場合、映像の再生を開始しない", async () => {
    const { app, camera, tracker, video, controls } = createApp();
    const pending = deferred<void>();
    const input = streamInput();
    vi.spyOn(camera, "requestCamera").mockResolvedValue(input);
    tracker.start.mockReturnValue(pending.promise);
    const start = app.startCamera();
    await vi.waitFor(() => expect(tracker.start).toHaveBeenCalledOnce());
    app.stopCamera();
    pending.resolve();
    await start;
    expect(input.stream.getTracks()[0].stop).toHaveBeenCalledOnce();
    expect(video.play).not.toHaveBeenCalled();
    expect(controls.setStatus).toHaveBeenLastCalledWith("stopped", "停止中");
});

it("映像の再生待ちに停止した場合、後着した結果で稼働中の表示へ戻らない", async () => {
    const { app, camera, video, controls } = createApp();
    const pending = deferred<void>();
    vi.spyOn(camera, "requestCamera").mockResolvedValue(streamInput());
    video.play.mockReturnValue(pending.promise);
    const start = app.startCamera();
    await vi.waitFor(() => expect(video.play).toHaveBeenCalledOnce());
    app.stopCamera();
    pending.reject(new Error("旧映像の再生失敗"));
    await start;
    expect(controls.setStatus).toHaveBeenLastCalledWith("stopped", "停止中");
});

it("再生ログ読込へ切り替えた場合、カメラの後着結果を解放する", async () => {
    const { app, camera, tracker, controls } = createApp();
    const pending = deferred<MotionDebugCameraRuntimeStart>();
    vi.spyOn(camera, "requestCamera").mockReturnValue(pending.promise);
    const start = app.startCamera();
    await app.loadRecording("recording");
    const input = streamInput();
    pending.resolve(input);
    await start;
    expect(input.stream.getTracks()[0].stop).toHaveBeenCalledOnce();
    expect(tracker.start).not.toHaveBeenCalled();
    expect(controls.setStatus).toHaveBeenLastCalledWith("loading", "再生ログ読み込み中");
});

it("固定動画の後着結果を現在の入力情報へ反映しない", async () => {
    const { app, camera, tracker } = createApp();
    const pending = deferred<MotionDebugCameraRuntimeStart>();
    vi.spyOn(camera, "requestFixture").mockReturnValue(pending.promise);
    const loading = app.loadVideoFixture("/old.webm");
    const current = streamInput();
    vi.spyOn(camera, "requestCamera").mockResolvedValue(current);
    await app.startCamera();
    const fixtureVideo = {
        pause: vi.fn(),
        removeAttribute: vi.fn(),
        load: vi.fn(),
    };
    const old = streamInput();
    pending.resolve({
        ...old,
        source: "fixture",
        fixture: {
            url: "/old.webm",
            video: fixtureVideo as unknown as HTMLVideoElement,
        },
    });
    await loading;
    expect(old.stream.getTracks()[0].stop).toHaveBeenCalledOnce();
    expect(fixtureVideo.pause).toHaveBeenCalledOnce();
    expect(fixtureVideo.removeAttribute).toHaveBeenCalledWith("src");
    expect(camera.getActiveFixtureUrl()).toBeUndefined();
    expect(camera.getActiveStream()).toBe(current.stream);
    expect(tracker.start).toHaveBeenCalledOnce();
});

it("固定動画のフレーム待ちを中断して video の読込と再生を解放する", async () => {
    const video = Object.assign(new EventTarget(), {
        play: vi.fn().mockResolvedValue(undefined),
        readyState: 0,
        captureStream: vi.fn(),
        pause: vi.fn(),
        removeAttribute: vi.fn(),
        load: vi.fn(),
    });
    vi.stubGlobal("document", { createElement: () => video });
    vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
    const controller = new AbortController();
    const request = createFixtureVideoStream("/clip.webm", controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.removeAttribute).toHaveBeenCalledWith("src");
    expect(video.load).toHaveBeenCalledOnce();
    expect(video.captureStream).not.toHaveBeenCalled();
});

it("再生だけの停止で進行中のライブ入力を停止表示にしない", async () => {
    const { app, camera, controls, replayRuntime } = createApp();
    const pending = deferred<MotionDebugCameraRuntimeStart>();
    vi.spyOn(camera, "requestCamera").mockReturnValue(pending.promise);
    const loading = app.startCamera();
    app.stopReplay();
    expect(replayRuntime.stopReplay).not.toHaveBeenCalled();
    expect(controls.setStatus).toHaveBeenLastCalledWith("loading", "カメラ起動中");
    pending.resolve(streamInput());
    await loading;
    expect(controls.setStatus).toHaveBeenLastCalledWith("running", "カメラ実行中");
});

it("再生ログ取得中の再生停止は読込要求を取り消す", async () => {
    const { app, replayRuntime } = createApp();
    const pending = deferred<void>();
    replayRuntime.loadRecording.mockImplementation(async (_, signal: AbortSignal) => {
        await pending.promise;
        signal.throwIfAborted();
    });
    const loading = app.loadRecording("recording");
    app.stopReplay();
    pending.resolve();
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect(replayRuntime.stopReplay).toHaveBeenCalledOnce();
});
