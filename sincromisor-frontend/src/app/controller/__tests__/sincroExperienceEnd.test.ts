import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DebugConsoleManager } from "../../../features/debug/model/debugConsoleManager";
import { SincroFaceTracker } from "../../../features/gaze/faceTracking/sincroFaceTracker";
import type { SincroTrackerWorkerOutputMessage } from "../../../features/gaze/trackingRuntime/sincroTrackerWorkerTypes";
import { TrackerRuntime } from "../../../features/gaze/trackingRuntime/trackerRuntime";
import { UserMediaAudioProcessor } from "../../../features/media/vad/userMediaAudioProcessor";
import { SincroAppSettingsModel } from "../../settings/sincroAppSettingsModel";
import { getActiveSincroAppController } from "../activeSincroAppController";
import { SincroAppController } from "../sincroAppController";
import type { SincroAppEvent } from "../sincroAppTypes";
import { SincroRtcSessionController } from "../sincroRtcSessionController";

const rtc = vi.hoisted(
    (): {
        starts: number;
        stops: number;
        startError?: Error;
        failReplacement?: (reason: string) => void;
        replace: ReturnType<typeof vi.fn>;
    } => ({
        replace: vi.fn(),
        starts: 0,
        stops: 0,
    }),
);
vi.mock("../../../features/rtc/rtcTalkClient", () => ({
    RTCTalkClient: class {
        replacementFailedCallback?: (reason: string, track: MediaStreamTrack) => void;
        constructor(options: { audioTrack: MediaStreamTrack }) {
            rtc.failReplacement = (reason) =>
                this.replacementFailedCallback?.(reason, options.audioTrack);
        }
        start() {
            if (rtc.startError) throw rtc.startError;
            ++rtc.starts;
        }
        stop() {
            ++rtc.stops;
        }
        setMute() {}
        replaceAudioTrack = rtc.replace;
    },
}));
class Track extends EventTarget {
    readyState = "live";
    enabled = true;
    constructor(readonly kind: string) {
        super();
    }
    stop = vi.fn(() => {
        this.readyState = "ended";
    });
    getSettings() {
        return {};
    }
}
const raw: Track[] = [];
const processed: Track[] = [];
const pending: {
    kind: string;
    resolve: (value: object) => void;
    reject: (error: unknown) => void;
}[] = [];
let defer = false;
let audioFailure: string | undefined;
function stream(track: Track) {
    return {
        getTracks: () => [track],
        getAudioTracks: () => (track.kind === "audio" ? [track] : []),
        getVideoTracks: () => (track.kind === "video" ? [track] : []),
    };
}
async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
    raw.length = processed.length = pending.length = 0;
    rtc.starts = rtc.stops = 0;
    rtc.replace.mockClear();
    rtc.startError = undefined;
    defer = false;
    audioFailure = undefined;
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", {
        querySelector: () => ({
            setAttribute() {},
            pause() {},
            addEventListener() {},
            removeEventListener() {},
            videoWidth: 640,
            videoHeight: 480,
        }),
    });
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getUserMedia: vi.fn((config) => {
                const kind = config.audio ? "audio" : "video";
                if (kind === "audio" && audioFailure)
                    return Promise.reject(new DOMException("private device detail", audioFailure));
                if (defer)
                    return new Promise((resolve, reject) =>
                        pending.push({ kind, resolve, reject }),
                    );
                const track = new Track(kind);
                raw.push(track);
                return Promise.resolve(stream(track));
            }),
            enumerateDevices: async () => [],
            addEventListener() {},
            removeEventListener() {},
        },
    });
    vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                authMode: "disabled",
                offerURL: "/offer",
                candidateURL: "/candidate",
                conversationModes: ["chat", "sincro"],
                iceServers: [],
            }),
        }),
    );
    vi.stubGlobal("caches", { open: async () => ({ match: async () => undefined }) });
    vi.spyOn(SincroAppSettingsModel.prototype, "connectMediaDevices").mockReturnValue(() => {});
    vi.spyOn(DebugConsoleManager.prototype, "setLocalAudioTrack").mockImplementation(() => {});
    vi.spyOn(UserMediaAudioProcessor.prototype, "dispose");
    vi.spyOn(TrackerRuntime.prototype, "startFaceTracking").mockResolvedValue();
    vi.spyOn(TrackerRuntime.prototype, "stopFaceTracking").mockImplementation(() => {});
    vi.spyOn(UserMediaAudioProcessor.prototype, "buildProcessedAudioTrack").mockImplementation(
        async () => {
            const track = new Track("audio");
            processed.push(track);
            return track as unknown as MediaStreamTrack; // reason: 機器境界だけを最小トラックへ置き換え、所有者による解放を観測する。
        },
    );
});
afterEach(() => {
    getActiveSincroAppController()?.endExperience();
    getActiveSincroAppController()?.releaseEventSubscriptions();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});
function app() {
    const value = new SincroAppController();
    value.dialog.updateCharacterAvailabilityStatus(true);
    value.dialog.updateUserMediaAvailabilityStatus(true);
    value.applySettings({
        talkMode: "sincro",
        enableCharacterGaze: true,
        enableSincroPoseTracking: true,
    });
    return value;
}
it("接続設定の取得失敗を通知し、停止や機器再取得を挟まず明示再試行する", async () => {
    const value = app();
    await settle();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network unavailable"));
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    expect(rtc.starts).toBe(0);
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toEqual({
        type: "connection_state",
        value: "rtc_start_failed",
        detail: "RTCの接続設定を取得できませんでした。接続を開始し直してください。",
    });
    const current = vi.fn();
    const unsubscribe = value.subscribe(current);
    unsubscribe();
    expect(current).toHaveBeenCalledWith(
        expect.objectContaining({
            type: "connection_state",
            value: "rtc_start_failed",
        }),
    );
    const before = value.calibration.getState();
    const requestCount = vi.mocked(fetch).mock.calls.length;
    value.start();
    value.start();
    await settle();
    expect(fetch).toHaveBeenCalledTimes(requestCount + 1);
    expect(rtc.starts).toBe(1);
    expect(raw).toHaveLength(2);
    expect(processed).toHaveLength(1);
    expect(value.calibration.getState()).toEqual(before);
    expect(events).toContainEqual({
        type: "connection_state",
        value: "connecting",
        detail: "接続設定を取得中",
    });
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toEqual({
        type: "connection_state",
        value: "connecting",
        detail: "running",
    });
});

it("クライアント準備の同期失敗を設定取得失敗と区別し、明示再試行する", async () => {
    const value = app();
    rtc.startError = new Error("client setup failed");
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toMatchObject({
        value: "rtc_start_failed",
        detail: "RTC接続の準備に失敗しました。接続を開始し直してください。",
    });
    const before = value.calibration.getState();
    rtc.startError = undefined;
    value.start();
    await settle();
    expect(rtc.starts).toBe(1);
    expect(processed).toHaveLength(2);
    expect(value.calibration.getState()).toEqual(before);
});

it("接続直前に提供対象外となったモードを選び直して再試行できる", async () => {
    const value = app();
    await settle();
    vi.mocked(fetch).mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                authMode: "disabled",
                offerURL: "/offer",
                candidateURL: "/candidate",
                conversationModes: ["chat"],
                iceServers: [],
            }),
        ),
    );
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    expect(rtc.starts).toBe(0);
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toMatchObject({
        value: "rtc_start_failed",
        detail: expect.stringContaining("キャラクターと話す"),
    });
    value.applySettings({ talkMode: "chat" });
    vi.mocked(fetch).mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                authMode: "disabled",
                offerURL: "/offer",
                candidateURL: "/candidate",
                conversationModes: ["chat"],
                iceServers: [],
            }),
        ),
    );
    value.start();
    await settle();
    expect(rtc.starts).toBe(1);
    expect(processed).toHaveLength(1);
});

it("設定取得待ちを停止した後の失敗は接続状態を変更しない", async () => {
    const value = app();
    await settle();
    let rejectConfig = (_error: Error) => {};
    vi.mocked(fetch).mockReturnValueOnce(
        new Promise((_resolve, reject) => {
            rejectConfig = reject;
        }),
    );
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    value.stopRTC();
    rejectConfig(new Error("old request"));
    await settle();
    expect(rtc.starts).toBe(0);
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toMatchObject({
        value: "stopped",
    });
    expect(events).not.toContainEqual(
        expect.objectContaining({
            type: "rtc_start_state",
            state: expect.objectContaining({ status: "failed" }),
        }),
    );
});

it("稼働中の全機器を終了し、設定変更から再取得せず明示再開始だけで新世代を開始する", async () => {
    const value = app();
    const events = vi.fn();
    value.subscribe(events);
    value.start();
    await settle();
    expect(raw).toHaveLength(2);
    expect(processed).toHaveLength(1);
    expect(rtc.starts).toBe(1);
    value.stopRTC();
    expect(raw.every((track) => track.readyState === "live")).toBe(true);
    const disposals = vi.mocked(UserMediaAudioProcessor.prototype.dispose).mock.calls.length;
    value.endExperience();
    value.endExperience();
    expect(vi.mocked(UserMediaAudioProcessor.prototype.dispose).mock.calls.length).toBeGreaterThan(
        disposals,
    );
    expect(TrackerRuntime.prototype.stopFaceTracking).toHaveBeenCalledWith(
        "sincro_face_tracking_stopped",
    );
    await settle();
    expect([...raw, ...processed].every((track) => track.readyState === "ended")).toBe(true);
    expect(value.calibration.getState().status).toBe("cancelled");
    const calls = vi.mocked(navigator.mediaDevices.getUserMedia).mock.calls.length;
    value.applySettings({ audioInputDeviceId: "next", videoInputDeviceId: "next" });
    await settle();
    expect(vi.mocked(navigator.mediaDevices.getUserMedia).mock.calls).toHaveLength(calls);
    expect(events).toHaveBeenCalledWith({
        type: "media_state",
        state: { experienceActive: false, microphone: "idle", camera: "idle" },
    });
    value.start();
    await settle();
    expect(raw).toHaveLength(4);
    expect(rtc.starts).toBe(2);
    expect(value.getSettingsSnapshot().audioInputDeviceId).toBe("next");
});
it("取得待ちの終了で後着した音声とカメラを解放し、接続・追跡を再開しない", async () => {
    const value = app();
    defer = true;
    value.start();
    await settle();
    expect(pending).toHaveLength(2);
    value.endExperience();
    for (const request of pending) {
        const track = new Track(request.kind);
        raw.push(track);
        request.resolve(stream(track));
    }
    await settle();
    expect(raw.every((track) => track.readyState === "ended")).toBe(true);
    expect(processed).toHaveLength(0);
    expect(rtc.starts).toBe(0);
    expect(TrackerRuntime.prototype.startFaceTracking).not.toHaveBeenCalled();
});
it("加工待ちの終了で元音声と後着した加工音声を解放する", async () => {
    let complete: (track: MediaStreamTrack) => void = () => {};
    vi.mocked(UserMediaAudioProcessor.prototype.buildProcessedAudioTrack).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                complete = resolve;
            }),
    );
    const value = app();
    value.start();
    await settle();
    value.endExperience();
    expect(raw.every((track) => track.readyState === "ended")).toBe(true);
    const track = new Track("audio");
    complete(track as unknown as MediaStreamTrack); // reason: 処理器から後着するトラックを最小のテスト用オブジェクトで表す。
    await settle();
    expect(track.readyState).toBe("ended");
    expect(rtc.starts).toBe(0);
});

it("マイク切替待ちを終了し、旧結果が明示再開始した体験へ割り込まない", async () => {
    const value = app();
    value.start();
    await settle();
    defer = true;
    value.applySettings({ audioInputDeviceId: "late" });
    await settle();
    expect(pending).toHaveLength(1);
    value.endExperience();
    expect([...raw, ...processed].every((track) => track.readyState === "ended")).toBe(true);
    defer = false;
    value.start();
    await settle();
    expect(rtc.starts).toBe(2);
    const late = new Track("audio");
    pending[0].resolve(stream(late));
    await settle();
    expect(late.readyState).toBe("ended");
    expect(rtc.starts).toBe(2);
    expect(raw.slice(-2).every((track) => track.readyState === "live")).toBe(true);
});

it("RTC終了の例外でも音声・カメラ・処理器を解放して失敗を返す", async () => {
    const value = app();
    value.start();
    await settle();
    vi.spyOn(SincroRtcSessionController.prototype, "stop").mockImplementationOnce(() => {
        throw new Error("shutdown failed");
    });
    expect(() => value.endExperience()).toThrow("Could not end all experience resources");
    expect([...raw, ...processed].every((track) => track.readyState === "ended")).toBe(true);
    expect(TrackerRuntime.prototype.stopFaceTracking).toHaveBeenCalledWith(
        "sincro_face_tracking_stopped",
    );
});

it("本番WorkerClientの初期化待ちを終了し、カメラの取得列を明示再開始へ進める", async () => {
    const workers: WaitingWorker[] = [];
    class WaitingWorker {
        onmessage?: (event: MessageEvent<SincroTrackerWorkerOutputMessage>) => void;
        onerror?: (event: ErrorEvent) => void;
        postMessage = vi.fn();
        terminate = vi.fn();
        constructor() {
            workers.push(this);
        }
        ready() {
            this.onmessage?.(
                new MessageEvent("message", { data: { type: "status", status: "ready" } }),
            );
        }
    }
    vi.stubGlobal("Worker", WaitingWorker);
    vi.stubGlobal("createImageBitmap", vi.fn());
    vi.stubGlobal(
        "MediaStream",
        class {
            addTrack() {}
        },
    );
    vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 });
    const video = {
        readyState: 0,
        setAttribute() {},
        pause() {},
        addEventListener() {},
        removeEventListener() {},
        videoWidth: 640,
        videoHeight: 480,
    };
    vi.stubGlobal("document", { querySelector: () => video });
    vi.mocked(TrackerRuntime.prototype.startFaceTracking).mockRestore();
    vi.mocked(TrackerRuntime.prototype.stopFaceTracking).mockRestore();
    const fallback = vi
        .spyOn(SincroFaceTracker.prototype, "initVision")
        .mockRejectedValue(new Error("cancel must not initialize fallback"));
    const value = app();
    value.start();
    await settle();
    expect(workers).toHaveLength(1);
    value.endExperience();
    await settle();
    expect(workers[0].terminate).toHaveBeenCalled();
    expect(raw.every((track) => track.readyState === "ended")).toBe(true);
    value.start();
    await settle();
    expect(workers).toHaveLength(2);
    expect(raw).toHaveLength(4);
    // 終了済みWorkerの遅延readyは、新しい初期化の完了として受理しない。
    workers[0].ready();
    await settle();
    expect(fallback).not.toHaveBeenCalled();
    workers[1].ready();
    await settle();
    expect(raw.slice(-2).every((track) => track.readyState === "live")).toBe(true);
    value.endExperience();
    await settle();
    expect(workers[1].terminate).toHaveBeenCalled();
    expect(raw.every((track) => track.readyState === "ended")).toBe(true);
});

it.each([
    ["NotAllowedError", "permission"],
    ["NotFoundError", "not-found"],
    ["NotReadableError", "other"],
])("音声取得の%sを分類し、稼働中のカメラを維持する", async (error, reason) => {
    audioFailure = error;
    const value = app();
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    expect(events).toContainEqual({
        type: "audio_input_state",
        state: { status: "failed", reason },
    });
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toMatchObject({
        value: "input_failed",
    });
    expect(events.filter((event) => event.type === "lifecycle").slice(-1)[0]).toMatchObject({
        state: "running",
    });
    expect(events.filter((event) => event.type === "media_state").slice(-1)[0]).toMatchObject({
        state: { experienceActive: true, camera: "active", microphone: "idle" },
    });
    expect(events.filter((event) => event.type === "error_message")).toHaveLength(0);
    expect(JSON.stringify(events)).not.toContain("private device detail");
    expect(rtc.starts).toBe(0);
    expect(raw).toHaveLength(1);
    value.endExperience();
    expect(raw[0].readyState).toBe("ended");
});

it("音声だけを一度再試行し、設定・較正・カメラを保って現在世代から一度接続する", async () => {
    audioFailure = "NotAllowedError";
    const value = app();
    value.applySettings({ titleText: "保持する題名" });
    const beforeStart = vi.fn();
    value.setStartHooks({ beforeStart });
    value.start();
    await settle();
    const calibration = value.calibration.getState();
    const camera = raw[0];
    value.applySettings({ audioInputDeviceId: "corrected" });
    await settle();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
    audioFailure = undefined;
    defer = true;
    value.retryAudioInput();
    value.retryAudioInput();
    value.start();
    await settle();
    expect(pending).toHaveLength(1);
    expect(pending[0].kind).toBe("audio");
    const audio = new Track("audio");
    raw.push(audio);
    pending[0].resolve(stream(audio));
    await settle();
    expect(rtc.starts).toBe(1);
    expect(TrackerRuntime.prototype.startFaceTracking).toHaveBeenCalledTimes(1);
    expect(beforeStart).toHaveBeenCalledTimes(1);
    expect(value.calibration.getState()).toEqual(calibration);
    expect(camera.readyState).toBe("live");
    expect(value.getSettingsSnapshot()).toMatchObject({
        titleText: "保持する題名",
        audioInputDeviceId: "corrected",
    });
});

it.each(["success", "failure"])(
    "終了した音声再試行の後着%sが新体験を変更しない",
    async (result) => {
        audioFailure = "NotAllowedError";
        const value = app();
        const events: SincroAppEvent[] = [];
        value.subscribe((event) => events.push(event));
        value.start();
        await settle();
        audioFailure = undefined;
        defer = true;
        value.retryAudioInput();
        await settle();
        expect(pending).toHaveLength(1);
        value.endExperience();
        expect(raw.every((track) => track.readyState === "ended")).toBe(true);
        defer = false;
        value.start();
        await settle();
        expect(rtc.starts).toBe(1);
        if (result === "success") {
            const late = new Track("audio");
            pending[0].resolve(stream(late));
            await settle();
            expect(late.readyState).toBe("ended");
        } else {
            pending[0].reject(new DOMException("old denial", "NotAllowedError"));
            await settle();
        }
        expect(rtc.starts).toBe(1);
        expect(
            events.filter((event) => event.type === "audio_input_state").slice(-1)[0],
        ).toMatchObject({ state: { status: "ready" } });
        expect(raw.slice(-2).every((track) => track.readyState === "live")).toBe(true);
    },
);

it("取得を受理した直後に終了した場合、遅延して機器取得を始めない", async () => {
    const value = app();
    value.start();
    value.endExperience();
    await settle();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(rtc.starts).toBe(0);
});

it("接続停止後の音声だけの再試行も接続表示へ反映し、カメラを再取得しない", async () => {
    audioFailure = "NotAllowedError";
    const value = app();
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    value.stopRTC();
    audioFailure = undefined;
    value.retryAudioInput();
    await settle();
    expect(rtc.starts).toBe(1);
    expect(TrackerRuntime.prototype.startFaceTracking).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event.type === "lifecycle").slice(-1)[0]).toMatchObject({
        state: "running",
    });
    expect(events.filter((event) => event.type === "connection_state").slice(-1)[0]).toMatchObject({
        value: "connecting",
    });
});

it("接続停止後に取得できたマイクは保持し、明示開始までRTCを開始しない", async () => {
    const value = app();
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    defer = true;
    value.start();
    await settle();
    value.stopRTC();
    const audio = new Track("audio");
    pending.find((request) => request.kind === "audio")?.resolve(stream(audio));
    await settle();
    expect(processed).toHaveLength(1);
    expect(audio.readyState).toBe("live");
    expect(rtc.starts).toBe(0);
    expect(events.filter((event) => event.type === "connection_state").pop()).toMatchObject({
        value: "stopped",
    });
    defer = false;
    value.start();
    await settle();
    expect(rtc.starts).toBe(1);
});

it("現用マイクの自然終了は接続を止め、音声だけの再試行で復帰する", async () => {
    const value = app();
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    const previous = raw.find((track) => track.kind === "audio");
    value.applySettings({ audioInputDeviceId: "next" });
    await settle();
    previous?.dispatchEvent(new Event("ended"));
    expect(rtc.stops).toBe(0);
    const current = raw.filter((track) => track.kind === "audio").pop();
    current?.dispatchEvent(new Event("ended"));
    expect(events.filter((event) => event.type === "audio_input_state").pop()).toMatchObject({
        state: { status: "failed", reason: "ended" },
    });
    expect(rtc.stops).toBe(1);
    value.retryAudioInput();
    await settle();
    expect(rtc.starts).toBe(2);
    expect(rtc.stops).toBe(1);
    expect(TrackerRuntime.prototype.startFaceTracking).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event.type === "audio_input_state").pop()).toMatchObject({
        state: { status: "ready" },
    });
});

it("加工待ちに終了した元マイクの後着結果を接続しない", async () => {
    let complete: (track: MediaStreamTrack) => void = () => {};
    vi.mocked(UserMediaAudioProcessor.prototype.buildProcessedAudioTrack).mockReturnValueOnce(
        new Promise<MediaStreamTrack>((resolve) => {
            complete = resolve;
        }),
    );
    const value = app();
    value.start();
    await settle();
    raw.find((track) => track.kind === "audio")?.dispatchEvent(new Event("ended"));
    const track = new Track("audio");
    complete(track as unknown as MediaStreamTrack); // reason: 加工待ちの実機トラックを模擬する。
    await settle();
    expect(track.readyState).toBe("ended");
    expect(rtc.starts).toBe(0);
});

it("マイク切替時に加工が失敗して現用入力を失った場合もRTCを停止する", async () => {
    const value = app();
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    vi.mocked(UserMediaAudioProcessor.prototype.buildProcessedAudioTrack).mockRejectedValueOnce(
        new Error("Could not build audio graph"),
    );
    value.applySettings({ audioInputDeviceId: "processor-failure" });
    await settle();
    expect(rtc.stops).toBe(1);
    expect(events.filter((event) => event.type === "audio_input_state").pop()).toMatchObject({
        state: { status: "failed" },
    });
    value.retryAudioInput();
    await settle();
    expect(rtc.starts).toBe(2);
    expect(rtc.stops).toBe(1);
});

it("旧マイクの切替が権限待ちでも再試行後の切替を進め、後着した失敗を通知しない", async () => {
    const value = app();
    value.start();
    await settle();
    defer = true;
    value.applySettings({ audioInputDeviceId: "awaiting-permission" });
    await settle();
    expect(pending).toHaveLength(1);
    raw.find((track) => track.kind === "audio")?.dispatchEvent(new Event("ended"));
    defer = false;
    value.retryAudioInput();
    await settle();
    value.applySettings({ audioInputDeviceId: "after-recovery" });
    await settle();
    expect(processed).toHaveLength(3);
    const notice = value.chat.getSnapshot().importantNotice;
    pending[0].reject(new DOMException("Expired request", "NotAllowedError"));
    await settle();
    expect(value.chat.getSnapshot().importantNotice).toBe(notice);
    expect(processed[2].readyState).toBe("live");
});

it.each([true, false])(
    "Bの取得待ちにCを選ぶとBを加工せず、Cの成功=%sに応じて送信を切り替える",
    async (success) => {
        const value = app();
        const events: SincroAppEvent[] = [];
        value.subscribe((event) => events.push(event));
        value.start();
        await settle();
        const a = raw.find((track) => track.kind === "audio");
        const b = new Track("audio");
        const c = new Track("audio");
        defer = true;
        value.applySettings({ audioInputDeviceId: "B" });
        await settle();
        value.applySettings({ audioInputDeviceId: "C" });
        pending[0].resolve(stream(b));
        await settle();
        expect(b.readyState).toBe("ended");
        expect(processed).toHaveLength(1);
        if (success) pending[1].resolve(stream(c));
        else pending[1].reject(new DOMException("missing", "NotFoundError"));
        await settle();
        expect(rtc.replace).toHaveBeenCalledTimes(success ? 1 : 0);
        expect(a?.readyState).toBe(success ? "ended" : "live");
        expect(processed[0].readyState).toBe(a?.readyState);
        if (success) {
            expect(rtc.replace).toHaveBeenCalledWith(processed[1]);
            expect(c.readyState).toBe("live");
            expect(processed[1].readyState).toBe("live");
        }
        expect(events.filter((event) => event.type === "audio_input_state").pop()).toMatchObject({
            state: { status: "ready" },
        });
        expect(rtc.stops).toBe(0);
    },
);

it("Bの加工待ちにCを選び取得に失敗すると、全音声を解放して明示再試行を待つ", async () => {
    const value = app();
    const events: SincroAppEvent[] = [];
    value.subscribe((event) => events.push(event));
    value.start();
    await settle();
    const b = new Track("audio");
    let complete = (_track: MediaStreamTrack) => {};
    const build = new Promise<MediaStreamTrack>((resolve) => {
        complete = resolve;
    });
    vi.mocked(UserMediaAudioProcessor.prototype.buildProcessedAudioTrack).mockReturnValueOnce(
        build,
    );
    value.applySettings({ audioInputDeviceId: "B" });
    await settle();
    audioFailure = "NotFoundError";
    value.applySettings({ audioInputDeviceId: "C" });
    complete(b as unknown as MediaStreamTrack); // reason: 加工結果を機器境界の模擬トラックで表す。
    await settle();
    expect(
        [...raw.filter((track) => track.kind === "audio"), ...processed, b].every(
            (track) => track.readyState === "ended",
        ),
    ).toBe(true);
    expect(rtc.replace).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === "audio_input_state").pop()).toMatchObject({
        state: { status: "failed", reason: "not-found" },
    });
    expect(rtc.stops).toBe(1);
    audioFailure = undefined;
    value.retryAudioInput();
    await settle();
    expect(rtc.starts).toBe(2);
    expect(rtc.stops).toBe(1);
    expect(TrackerRuntime.prototype.startFaceTracking).toHaveBeenCalledTimes(1);
});

it.each(["未提供", "取得失敗"])(
    "置換時の%sを設定欄へ通知し、取得済み音声で明示再試行する",
    async (failure) => {
        const value = app();
        const events: SincroAppEvent[] = [];
        value.subscribe((event) => events.push(event));
        value.start();
        await settle();
        const reason =
            failure === "未提供"
                ? "この配置では「キャラクターになる」を利用できません。「キャラクターと話す」を選んでください。"
                : "RTCの接続設定を取得できませんでした。接続を開始し直してください。";
        rtc.failReplacement?.(reason);
        expect(events.filter((event) => event.type === "connection_state").pop()).toMatchObject({
            value: "rtc_start_failed",
            detail: reason,
        });
        expect(value.getSettingsSnapshot().talkMode).toBe("sincro");
        if (failure === "未提供") value.applySettings({ talkMode: "chat" });
        // モードを離れる操作自体は較正を解除するため、再試行の前後で比較する。
        const before = value.calibration.getState();
        expect(rtc.starts).toBe(1);
        value.start();
        await settle();
        expect(rtc.starts).toBe(2);
        expect(rtc.stops).toBe(0);
        expect(processed).toHaveLength(1);
        expect(processed[0].readyState).toBe("live");
        expect(value.calibration.getState()).toEqual(before);
        expect(TrackerRuntime.prototype.startFaceTracking).toHaveBeenCalledTimes(1);
    },
);
