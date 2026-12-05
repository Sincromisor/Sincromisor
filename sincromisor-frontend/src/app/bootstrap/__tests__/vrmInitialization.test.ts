import { afterEach, expect, it, vi } from "vitest";

const { coreStart, sceneStart, sceneOptions, poseSettings, motionTuning, characterVisible } =
    vi.hoisted(() => ({
        coreStart: vi.fn(),
        sceneStart: vi.fn(),
        sceneOptions: vi.fn(),
        poseSettings: vi.fn(),
        motionTuning: vi.fn(),
        characterVisible: vi.fn(),
    }));
// DOM通知は起動順序の確認対象外とし、復元失敗時の通常画面通知も置き換える。
vi.mock("../../../features/dialog/model/dialogNotificationService", () => ({
    DialogNotificationService: class {
        writeInfo() {}
        writeError() {}
        writePageError() {}
    },
}));
vi.mock("../../controller/sincroController", () => ({
    SincroController: class {
        restoreAudioTuning() {}
        releaseTrackingSubscriptions() {}
        start() {
            coreStart();
        }
    },
}));
vi.mock("../../../character/scene/vrmScene", () => ({
    VRMScene: class {
        readonly ready = Promise.resolve();
        async replaceVrm() {}
        constructor(options: unknown) {
            sceneOptions(options);
        }
        start() {
            sceneStart();
        }
        enableLookingGlassStartButton() {}
        setSincroPoseRetargetConfig(config: unknown) {
            poseSettings(config);
        }
        setTransparentBackground() {}
        setCharacterVisible(visible: boolean) {
            characterVisible(visible);
        }
        setCharacterMotionTuning(tuning: unknown) {
            motionTuning(tuning);
        }
    },
}));
vi.mock("../../../character/vrm360/vrm360Scene", async () => ({
    VRM360Scene: (await import("../../../character/scene/vrmScene")).VRMScene,
}));
vi.mock("../../../character/lookingGlass/lookingGlassVrmScene", async () => ({
    LookingGlassVRMScene: (await import("../../../character/scene/vrmScene")).VRMScene,
}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("実際の3ページ入口で設定確定後に手動・OBS開始し、再開始を抑止する", async () => {
    for (const obs of [false, true]) {
        for (const page of [
            "simple",
            "simple-chat",
            "simple-echo",
            "simple-invalid",
            "360",
            "lookingGlass",
        ] as const) {
            vi.resetModules();
            const win = Object.assign(new EventTarget(), {
                localStorage: {
                    getItem: () =>
                        JSON.stringify({
                            version: 1,
                            settings: {
                                titleText: "復元済み",
                                characterMotionScale: 0.72,
                                sincroPoseRetargetScale: 0.68,
                                talkMode: "sincro",
                            },
                        }),
                    setItem: vi.fn(() => {
                        throw new Error("初期化中は保存しない");
                    }),
                },
                location: {
                    search: `?talkMode=${page === "simple-echo" ? "echo" : page === "simple-chat" ? "chat" : page === "simple-invalid" ? "invalid" : "sincro"}`,
                },
                ...(obs ? { obsstudio: {} } : {}),
            });
            vi.stubGlobal("window", win);
            vi.stubGlobal("document", { querySelector: () => ({}) });
            vi.stubGlobal("navigator", {
                mediaDevices: {
                    getUserMedia: vi.fn(),
                    enumerateDevices: async () => [],
                    addEventListener() {},
                },
            });
            coreStart.mockClear();
            sceneStart.mockClear();
            const { frontendLogger } = await import("../../../shared/logging/appLogger");
            vi.spyOn(frontendLogger, "debug").mockImplementation(() => {});
            vi.spyOn(frontendLogger, "error").mockImplementation(() => {});
            const cachedWarning = vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
            const { getActiveSincroAppController } = await import(
                "../../controller/activeSincroAppController"
            );
            const { ChatMessageService } = await import(
                "../../../features/conversation/chat/model/chatMessageService"
            );
            const greeting = vi.spyOn(ChatMessageService.getService(), "writeSystemMessage");
            const userGreeting = vi.spyOn(
                ChatMessageService.getService(),
                "writeUnknownUserMessage",
            );
            coreStart.mockImplementation(() => {
                const app = getActiveSincroAppController();
                expect(app?.getSettingsSnapshot()).toMatchObject({
                    titleText: "復元済み",
                    characterMotionScale: 0.72,
                    sincroPoseRetargetScale: 0.68,
                    enableCharacter: true,
                    enableCharacterGaze: page !== "360",
                    enableAutoMute: false,
                    ...(page.startsWith("simple")
                        ? {
                              talkMode:
                                  page === "simple-echo"
                                      ? "echo"
                                      : page === "simple-chat"
                                        ? "chat"
                                        : "sincro",
                          }
                        : {}),
                });
                const calibration = app?.calibration.getState();
                expect(calibration?.status).toBe(
                    app?.getSettingsSnapshot().talkMode === "sincro" ? "active" : "idle",
                );
                app?.start();
                expect(app?.calibration.getState()).toBe(calibration);
            });
            const roots = {
                canvasRoot: Object.create(null),
                characterControlLayer: Object.create(null),
            };
            if (page.startsWith("simple"))
                (await import("../../../pages/simpleVrm/mainVrm")).initializeSimpleVrmPage(roots);
            else if (page === "360")
                (await import("../../../pages/vrm360/mainVrm360")).initializeVrm360Page(roots);
            else
                (
                    await import("../../../pages/lookingGlassVrm/mainVrmLookingGlass")
                ).initializeLookingGlassVrmPage(roots);
            await vi.waitFor(() => expect(getActiveSincroAppController()).toBeDefined());
            const app = getActiveSincroAppController();
            await vi.waitFor(() => expect(coreStart).toHaveBeenCalledTimes(obs ? 1 : 0));
            app?.start();
            app?.start();
            await vi.waitFor(() => expect(coreStart).toHaveBeenCalledOnce());
            expect(win.localStorage.setItem).not.toHaveBeenCalled();
            expect(sceneStart).toHaveBeenCalledOnce();
            expect(sceneOptions).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    ...roots,
                    xrMode: !page.startsWith("simple"),
                    ...(page.startsWith("simple")
                        ? { enableInitialUpperBodyFraming: true, indoorScene: true }
                        : {}),
                }),
            );
            expect(poseSettings).toHaveBeenLastCalledWith(app?.pose.getConfig());
            expect(characterVisible).toHaveBeenLastCalledWith(true);
            expect(motionTuning).toHaveBeenLastCalledWith(
                expect.objectContaining({ motionScale: 0.72 }),
            );
            expect(greeting).not.toHaveBeenCalled();
            expect(userGreeting).not.toHaveBeenCalled();
            await vi.waitFor(() =>
                expect(cachedWarning).toHaveBeenCalledWith(
                    "Failed to load cached VRM thumbnail.",
                    expect.anything(),
                ),
            );
            app?.releaseEventSubscriptions();
            greeting.mockRestore();
            userGreeting.mockRestore();
        }
    }
});

it("初期化失敗を入口へ報告し、OBSも手動も部分的に開始しない", async () => {
    vi.resetModules();
    coreStart.mockClear();
    sceneStart.mockClear();
    vi.stubGlobal(
        "window",
        Object.assign(new EventTarget(), { obsstudio: {}, location: { search: "" } }),
    );
    vi.stubGlobal("document", { querySelector: () => ({}) });
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getUserMedia: vi.fn(),
            enumerateDevices: async () => [],
            addEventListener() {},
        },
    });
    const { SincroAppSettingsModel } = await import("../../settings/sincroAppSettingsModel");
    const { getActiveSincroAppController } = await import(
        "../../controller/activeSincroAppController"
    );
    vi.spyOn(SincroAppSettingsModel.prototype, "updateCharacterStatus").mockImplementation(() => {
        throw new Error("initialization failed");
    });
    const { initializeSimpleVrmPage } = await import("../../../pages/simpleVrm/mainVrm");
    expect(() =>
        initializeSimpleVrmPage({
            canvasRoot: Object.create(null),
            characterControlLayer: Object.create(null),
        }),
    ).toThrow("initialization failed");
    expect(() => getActiveSincroAppController()?.start()).not.toThrow();
    expect(getActiveSincroAppController()?.calibration.getState()).toEqual({ status: "idle" });
    expect(coreStart).not.toHaveBeenCalled();
    expect(sceneStart).not.toHaveBeenCalled();
    getActiveSincroAppController()?.releaseEventSubscriptions();
});
