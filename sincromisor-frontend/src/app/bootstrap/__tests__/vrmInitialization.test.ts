import { afterEach, expect, it, vi } from "vitest";

const {
    coreStart,
    sceneStart,
    sceneDispose,
    sceneOptions,
    sceneReadyQueue,
    poseSettings,
    motionTuning,
    characterVisible,
} = vi.hoisted(() => ({
    coreStart: vi.fn(),
    sceneStart: vi.fn(),
    sceneDispose: vi.fn(),
    sceneOptions: vi.fn(),
    sceneReadyQueue: [] as Array<Promise<void>>,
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
        prepareAudioLipSync() {}
        releaseTrackingSubscriptions() {}
        start() {
            coreStart();
        }
    },
}));
vi.mock("../../../character/scene/vrmScene", () => ({
    VRMScene: class {
        readonly ready: Promise<void>;
        async replaceVrm() {}
        constructor(options: unknown) {
            sceneOptions(options);
            this.ready = sceneReadyQueue.shift() ?? Promise.resolve();
        }
        start() {
            sceneStart();
        }
        dispose() {
            sceneDispose();
        }
        enableLookingGlassStartButton() {}
        setSincroPoseRetargetConfig(config: unknown) {
            poseSettings(config);
        }
        setConversationScene() {}
        setRenderQualityMode() {}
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
            "simple-translate",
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
                    search: `?talkMode=${page === "simple-translate" ? "translate" : page === "simple-echo" ? "echo" : page === "simple-chat" ? "chat" : page === "simple-invalid" ? "invalid" : "sincro"}`,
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
                                      : page === "simple-translate"
                                        ? "translate"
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
                    rendererPage: page.startsWith("simple")
                        ? "simple-vrm"
                        : page === "360"
                          ? "vrm360"
                          : "looking-glass-vrm",
                    ...(page.startsWith("simple")
                        ? {
                              enableInitialUpperBodyFraming: true,
                              indoorScene: true,
                          }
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

it("初回準備の失敗や取消しで候補シーンを破棄し、次の明示開始で重複せず再試行できる", async () => {
    vi.resetModules();
    coreStart.mockClear();
    sceneStart.mockClear();
    sceneDispose.mockClear();
    sceneReadyQueue.length = 0;

    vi.stubGlobal(
        "window",
        Object.assign(new EventTarget(), {
            localStorage: { getItem: () => null, setItem: vi.fn() },
            location: { search: "?talkMode=chat" },
        }),
    );
    vi.stubGlobal("document", { querySelector: () => ({}) });
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getUserMedia: vi.fn(),
            enumerateDevices: async () => [],
            addEventListener() {},
        },
    });
    const { frontendLogger } = await import("../../../shared/logging/appLogger");
    vi.spyOn(frontendLogger, "debug").mockImplementation(() => {});
    vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
    vi.spyOn(frontendLogger, "error").mockImplementation(() => {});

    let rejectFirst!: (reason?: unknown) => void;
    const firstReady = new Promise<void>((_res, rej) => {
        rejectFirst = rej;
    });
    void firstReady.catch(() => undefined);
    sceneReadyQueue.push(firstReady, Promise.resolve());

    const { getActiveSincroAppController } = await import(
        "../../controller/activeSincroAppController"
    );
    const { initializeSimpleVrmPage } = await import("../../../pages/simpleVrm/mainVrm");
    initializeSimpleVrmPage({
        canvasRoot: Object.create(null),
        characterControlLayer: Object.create(null),
    });
    await vi.waitFor(() => expect(getActiveSincroAppController()).toBeDefined());
    const app = getActiveSincroAppController();

    // 1回目は準備失敗 → 候補シーンが破棄され、機器は開始されない。
    app?.start();
    await vi.waitFor(() => expect(sceneStart).toHaveBeenCalledTimes(1));
    rejectFirst(new Error("renderer init failed"));
    await vi.waitFor(() => expect(sceneDispose).toHaveBeenCalledTimes(1));
    expect(coreStart).not.toHaveBeenCalled();

    // 2回目は新しい候補シーンから再試行して成功する。
    app?.start();
    await vi.waitFor(() => expect(coreStart).toHaveBeenCalledOnce());
    expect(sceneStart).toHaveBeenCalledTimes(2);

    // アプリ解除時に採用済みシーンも破棄される。
    app?.releaseEventSubscriptions();
    expect(sceneDispose).toHaveBeenCalledTimes(2);
});

it("通常画面で試験用の vrmForceWebGL 指定を引き継ぎ、キャラクター無効時はシーンを生成しない", async () => {
    vi.resetModules();
    coreStart.mockClear();
    sceneStart.mockClear();
    sceneOptions.mockClear();
    sceneReadyQueue.length = 0;

    vi.stubGlobal(
        "window",
        Object.assign(new EventTarget(), {
            localStorage: { getItem: () => null, setItem: vi.fn() },
            location: { search: "?talkMode=chat&vrmForceWebGL=1" },
        }),
    );
    vi.stubGlobal("document", { querySelector: () => ({}) });
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getUserMedia: vi.fn(),
            enumerateDevices: async () => [],
            addEventListener() {},
        },
    });
    const { frontendLogger } = await import("../../../shared/logging/appLogger");
    vi.spyOn(frontendLogger, "debug").mockImplementation(() => {});
    vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
    vi.spyOn(frontendLogger, "error").mockImplementation(() => {});

    const { getActiveSincroAppController } = await import(
        "../../controller/activeSincroAppController"
    );
    const { initializeSimpleVrmPage } = await import("../../../pages/simpleVrm/mainVrm");
    initializeSimpleVrmPage({
        canvasRoot: Object.create(null),
        characterControlLayer: Object.create(null),
    });
    await vi.waitFor(() => expect(getActiveSincroAppController()).toBeDefined());
    const app = getActiveSincroAppController();
    app?.start();
    await vi.waitFor(() => expect(coreStart).toHaveBeenCalledOnce());
    expect(sceneOptions).toHaveBeenLastCalledWith(
        expect.objectContaining({
            rendererPage: "simple-vrm",
            forceWebGL: true,
        }),
    );
    app?.releaseEventSubscriptions();

    // キャラクター無効設定では VRMScene を生成せずアプリのみ開始する。
    vi.resetModules();
    coreStart.mockClear();
    sceneStart.mockClear();
    sceneOptions.mockClear();
    vi.stubGlobal(
        "window",
        Object.assign(new EventTarget(), {
            localStorage: {
                getItem: () =>
                    JSON.stringify({
                        version: 1,
                        settings: { enableCharacter: false, talkMode: "chat" },
                    }),
                setItem: vi.fn(),
            },
            location: { search: "?talkMode=chat" },
        }),
    );
    vi.stubGlobal("document", { querySelector: () => ({}) });
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getUserMedia: vi.fn(),
            enumerateDevices: async () => [],
            addEventListener() {},
        },
    });
    const { frontendLogger: logger2 } = await import("../../../shared/logging/appLogger");
    vi.spyOn(logger2, "debug").mockImplementation(() => {});
    vi.spyOn(logger2, "warn").mockImplementation(() => {});
    vi.spyOn(logger2, "error").mockImplementation(() => {});
    const { getActiveSincroAppController: getApp2 } = await import(
        "../../controller/activeSincroAppController"
    );
    const { initializeSimpleVrmPage: initPage2 } = await import("../../../pages/simpleVrm/mainVrm");
    initPage2({
        canvasRoot: Object.create(null),
        characterControlLayer: Object.create(null),
    });
    await vi.waitFor(() => expect(getApp2()).toBeDefined());
    const app2 = getApp2();
    app2?.start();
    await vi.waitFor(() => expect(coreStart).toHaveBeenCalledOnce());
    expect(sceneOptions).not.toHaveBeenCalled();
    expect(sceneStart).not.toHaveBeenCalled();
    app2?.releaseEventSubscriptions();
});

it("非Secure ContextでgetUserMediaが無いときはHTTPSまたはlocalhost必須の案内を設定する", async () => {
    for (const [isSecureContext, expectedHint] of [
        [false, "マイクを利用するには HTTPS または localhost でアクセスしてください。"],
        [true, "このブラウザーではマイク入力を取得できません。"],
    ] as const) {
        vi.resetModules();
        vi.stubGlobal(
            "window",
            Object.assign(new EventTarget(), {
                isSecureContext,
                localStorage: { getItem: () => null, setItem: vi.fn() },
                location: { search: "?talkMode=chat" },
            }),
        );
        vi.stubGlobal("document", { querySelector: () => ({}) });
        vi.stubGlobal("navigator", {});
        const { frontendLogger } = await import("../../../shared/logging/appLogger");
        vi.spyOn(frontendLogger, "debug").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "warn").mockImplementation(() => {});
        vi.spyOn(frontendLogger, "error").mockImplementation(() => {});
        const { getActiveSincroAppController } = await import(
            "../../controller/activeSincroAppController"
        );
        const { initializeSimpleVrmPage } = await import("../../../pages/simpleVrm/mainVrm");
        initializeSimpleVrmPage({
            canvasRoot: Object.create(null),
            characterControlLayer: Object.create(null),
        });
        await vi.waitFor(() => expect(getActiveSincroAppController()).toBeDefined());
        const app = getActiveSincroAppController();
        await vi.waitFor(() =>
            expect(app?.getDialogUiState()).toMatchObject({
                startButtonDisabled: true,
                startButtonHint: expectedHint,
            }),
        );
        app?.releaseEventSubscriptions();
    }
});
