import { afterEach, expect, it, vi } from "vitest";
import { rtcConfigManager } from "../../../features/rtc/sincroRtcConfigManager";
import { getActiveSincroAppController } from "../../controller/activeSincroAppController";
import { SincroAppController } from "../../controller/sincroAppController";
import { SincroAppSettingsModel } from "../../settings/sincroAppSettingsModel";
import { defaultSincroAppSettingsSnapshot } from "../sincroAppSettingsDefaults";
import {
    SincroAppSettingsPersistence,
    sincroSettingsStorageKey,
} from "../sincroAppSettingsPersistence";

// DOMを持たない設定試験では、復元失敗時の画面通知を描画しない。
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
        start() {}
    },
}));
afterEach(() => {
    getActiveSincroAppController()?.releaseEventSubscriptions();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function storage() {
    const data = new Map<string, string>();
    const localStorage = {
        getItem: vi.fn((key: string) => data.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
            data.set(key, value);
        }),
    };
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
    vi.stubGlobal("document", { querySelector: () => ({}) });
    return localStorage;
}

it("保存値を項目別に検証し、精度・機器既定・ページ分離を保って読み戻す", () => {
    const local = storage();
    const saved = new SincroAppSettingsPersistence("simple-vrm");
    saved.save({
        sceneId: "obs",
        windowMonth: "live",
        windowHour: 0,
        windowWeather: "snow",
        windowQuality: "light",
        characterMotionScale: 0.72,
        sincroPoseRetargetScale: 0.68,
        audioInputDeviceId: undefined,
        titleText: "保存",
        enableTalk: false,
    });
    expect(new SincroAppSettingsPersistence("simple-vrm").load()).toEqual({
        sceneId: "obs",
        windowMonth: "live",
        windowHour: 0,
        windowWeather: "snow",
        windowQuality: "light",
        characterMotionScale: 0.72,
        sincroPoseRetargetScale: 0.68,
        audioInputDeviceId: undefined,
        titleText: "保存",
    });
    expect(new SincroAppSettingsPersistence("vrm360").load()).toEqual({});
    local.setItem(
        sincroSettingsStorageKey("simple-vrm"),
        JSON.stringify({
            version: 1,
            settings: {
                titleText: "有効",
                talkMode: "bad",
                windowMonth: 0,
                windowHour: 24,
                windowWeather: "bad",
                windowQuality: "bad",
                enableCharacter: "yes",
                lgNumViews: 10.5,
                characterMotionScale: 4,
            },
        }),
    );
    expect(saved.load()).toEqual({ titleText: "有効" });
    for (const raw of ["{", '{"version":2,"settings":{"titleText":"未対応"}}', "null"]) {
        local.setItem(sincroSettingsStorageKey("simple-vrm"), raw);
        expect(new SincroAppSettingsPersistence("simple-vrm").load()).toEqual({});
    }
    local.getItem.mockImplementation(() => {
        throw new Error("denied");
    });
    local.setItem.mockImplementation(() => {
        throw new Error("full");
    });
    expect(new SincroAppSettingsPersistence("simple-vrm").load()).toEqual({});
    expect(() => saved.save({ titleText: "保存失敗" })).not.toThrow();
});

it("復元と利用不可通知では保存せず、利用者変更・URL優先・直接のプリセット解除を保存する", () => {
    const local = storage();
    const saved = new SincroAppSettingsPersistence("simple-vrm");
    saved.save({
        talkMode: "sincro",
        enableCharacterGaze: true,
        characterMotionScale: 0.72,
        sincroPoseRetargetScale: 0.68,
        audioInputDeviceId: "missing",
        enableVenueNoiseMode: true,
    });
    local.setItem.mockClear();
    const app = new SincroAppController();
    app.dialog.updateCharacterAvailabilityStatus(true);
    app.restoreSettings("simple-vrm", { talkMode: "chat" }, { talkMode: "chat" });
    expect(app.getSettingsSnapshot()).toMatchObject({
        talkMode: "chat",
        characterMotionScale: 0.72,
        sincroPoseRetargetScale: 0.68,
        audioInputDeviceId: "missing",
    });
    app.dialog.updateUserMediaAvailabilityStatus(false);
    expect(local.setItem).not.toHaveBeenCalled();
    expect(saved.load()).toMatchObject({
        talkMode: "sincro",
        enableCharacterGaze: true,
        audioInputDeviceId: "missing",
    });
    app.applySettings({ titleText: "編集", audioInputDeviceId: undefined });
    SincroAppSettingsModel.getShared().updateSettings({ enableVenueNoiseMode: false });
    expect(saved.load()).toMatchObject({
        titleText: "編集",
        talkMode: "sincro",
        enableVenueNoiseMode: false,
        enableCharacterGaze: true,
        audioInputDeviceId: undefined,
    });
    app.applySettings({ lgTargetY: 1.35 });
    expect(saved.load().lgTargetY).toBe(1.35);
});

it.each(["looking-glass-vrm", "vrm360"] as const)(
    "%sで標準の構図を適用しても目元の奥行きを丸めない",
    (page) => {
        storage();
        const saved = new SincroAppSettingsPersistence(page);
        saved.save({ lgTargetZ: 0.2, lgTargetY: 1.35 });
        const app = new SincroAppController();
        app.restoreSettings(page, {}, {});
        expect(app.getSettingsSnapshot()).toMatchObject({ lgTargetZ: 0.2, lgTargetY: 1.35 });
        const { lgTargetY, lgTargetZ, lgTargetDiam } = defaultSincroAppSettingsSnapshot;
        app.applySettings({ lgTargetY, lgTargetZ, lgTargetDiam });
        expect(saved.load()).toMatchObject({
            lgTargetY: 1.13,
            lgTargetZ: 0.074,
            lgTargetDiam: 1.09,
        });
    },
);

it("視線・姿勢の不正項目と観測値を除外し、通常強度とラジアン精度を保つ", () => {
    const local = storage();
    const angle = (34 * Math.PI) / 180;
    local.setItem(
        sincroSettingsStorageKey("simple-vrm"),
        JSON.stringify({
            version: 1,
            settings: { sincroPoseRetargetScale: 0.68 },
            gaze: { minimumHoldMs: 1250, deadband: -1, oneEuroDCutoff: 1.25, faceX: 0.2 },
            pose: {
                intensityScale: "bad",
                smoothingMs: 175,
                armIkMaxLiftRad: angle,
                armIkMode: "invalid",
                torsoLeanRad: 1,
                avatarMotionProfile: {},
            },
        }),
    );
    const saved = new SincroAppSettingsPersistence("simple-vrm");
    expect(saved.load().sincroPoseRetargetScale).toBe(0.68);
    expect(saved.getPoseTuning()).toEqual({ smoothingMs: 175, armIkMaxLiftRad: angle });
    expect(saved.getGazeTuning()).toMatchObject({
        minimumHoldMs: 1250,
        oneEuroDCutoff: 1.25,
        deadband: 0.0025,
    });
    expect(saved.getGazeTuning()).not.toHaveProperty("faceX");
    saved.save({ titleText: "通常設定変更" });
    const restored = new SincroAppSettingsPersistence("simple-vrm");
    restored.load();
    expect(restored.getPoseTuning()).toEqual(saved.getPoseTuning());
    expect(restored.getGazeTuning()).toEqual(saved.getGazeTuning());
});

it.each(["off", "composer"])(
    "旧切り戻し設定%sを読み捨て、他の姿勢調整を復元・再保存する",
    (mode) => {
        const local = storage();
        const key = sincroSettingsStorageKey("simple-vrm");
        local.setItem(
            key,
            JSON.stringify({
                version: 1,
                settings: { titleText: "旧設定" },
                pose: { composerSemanticFingerApplicationMode: mode, smoothingMs: 175 },
            }),
        );
        const saved = new SincroAppSettingsPersistence("simple-vrm");
        expect(saved.load()).toEqual({ titleText: "旧設定" });
        expect(saved.getPoseTuning()).toEqual({ smoothingMs: 175 });
        saved.save({ titleText: "更新" });
        expect(JSON.parse(local.getItem(key) ?? "{}").pose).toEqual({ smoothingMs: 175 });
    },
);

it("echoを保存・復元し、明示したURL設定を優先する", () => {
    storage();
    new SincroAppSettingsPersistence("simple-vrm").save({ talkMode: "echo" });
    expect(new SincroAppSettingsPersistence("simple-vrm").load()).toEqual({ talkMode: "echo" });
    const app = new SincroAppController();
    app.restoreSettings("simple-vrm", { talkMode: "chat" }, {});
    expect(app.getSettingsSnapshot().talkMode).toBe("echo");
    app.restoreSettings("simple-vrm", { talkMode: "chat" }, { talkMode: "sincro" });
    expect(app.getSettingsSnapshot().talkMode).toBe("sincro");
});

it("playbackを保存・復元する", () => {
    storage();
    new SincroAppSettingsPersistence("simple-vrm").save({ talkMode: "playback" });
    expect(new SincroAppSettingsPersistence("simple-vrm").load()).toEqual({ talkMode: "playback" });
    const app = new SincroAppController();
    app.restoreSettings("simple-vrm", { talkMode: "chat" }, {});
    expect(app.getSettingsSnapshot().talkMode).toBe("playback");
    app.restoreSettings("simple-vrm", { talkMode: "chat" }, { talkMode: "echo" });
    expect(app.getSettingsSnapshot().talkMode).toBe("echo");
});

it("空の題名を編集値として保存し、その後の入力も復元する", () => {
    storage();
    const app = new SincroAppController();
    app.restoreSettings("simple-vrm", {}, {});
    app.applySettings({ titleText: "" });
    expect(app.getSettingsSnapshot().titleText).toBe("");
    expect(new SincroAppSettingsPersistence("simple-vrm").load().titleText).toBe("");
    app.applySettings({ titleText: "新しい題名" });
    expect(new SincroAppSettingsPersistence("simple-vrm").load().titleText).toBe("新しい題名");
});

it("適用値を保って未保存状態を通知し、再試行の成功を同じ購読へ伝える", () => {
    const local = storage();
    const app = new SincroAppController();
    app.restoreSettings("simple-vrm", {}, {});
    const notify = vi.fn();
    const unsubscribe = app.settingsStore.subscribe(notify);
    local.setItem.mockImplementationOnce(() => {
        throw new Error("full");
    });
    app.applySettings({ titleText: "保持する入力" });
    expect(app.getSettingsSnapshot().titleText).toBe("保持する入力");
    expect(app.settingsStore.getSnapshot().saveFailed).toBe(true);
    app.retrySettingsSave();
    expect(app.settingsStore.getSnapshot().saveFailed).toBe(false);
    expect(new SincroAppSettingsPersistence("simple-vrm").load().titleText).toBe("保持する入力");
    expect(notify).toHaveBeenCalled();
    unsubscribe();
});

it.each([
    [{ transparentBackground: true }, "obs"],
    [{ transparentBackground: false }, "room"],
    [{ sceneId: "room", transparentBackground: true }, "room"],
    [{ sceneId: "obs", transparentBackground: false }, "obs"],
    [{ sceneId: "unknown", transparentBackground: true }, "room"],
    [{ sceneId: null, transparentBackground: true }, "room"],
] as const)("旧設定とシーン識別子の優先順位を保って再保存する %j", (input, expected) => {
    const local = storage();
    const key = sincroSettingsStorageKey("simple-vrm");
    local.setItem(key, JSON.stringify({ version: 1, settings: { ...input, titleText: "題名" } }));
    const saved = new SincroAppSettingsPersistence("simple-vrm");
    expect(saved.load()).toEqual({ sceneId: expected, titleText: "題名" });
    saved.save({ characterMotionScale: 0.5 });
    expect(JSON.parse(local.getItem(key) ?? "{}").settings).toEqual({
        sceneId: expected,
        titleText: "題名",
        characterMotionScale: 0.5,
    });
});

it("翻訳モードと方向・声色を保存して復元する", () => {
    storage();
    const persistence = new SincroAppSettingsPersistence("simple-vrm");
    persistence.save({
        talkMode: "translate",
        translateDirection: "en2ja",
        translateVoicePreset: "male",
    });
    expect(new SincroAppSettingsPersistence("simple-vrm").load()).toEqual({
        talkMode: "translate",
        translateDirection: "en2ja",
        translateVoicePreset: "male",
    });
});

it("旧保存値と不正な翻訳設定には既定値を適用する", () => {
    const local = storage();
    local.setItem(
        sincroSettingsStorageKey("simple-vrm"),
        JSON.stringify({
            version: 1,
            settings: {
                talkMode: "translate",
                translateDirection: "bad",
                translateVoicePreset: "bad",
            },
        }),
    );
    const app = new SincroAppController();
    app.restoreSettings("simple-vrm", {}, {});
    expect(app.getSettingsSnapshot()).toMatchObject({
        talkMode: "translate",
        translateDirection: "ja2en",
        translateVoicePreset: "self",
    });
});

it.each(["初回", "保存済み", "URL", "操作中", "両モード"] as const)(
    "最初の設定取得成功時だけ未指定の体験を補う（%s）",
    (scenario) => {
        storage();
        const persistence = new SincroAppSettingsPersistence("simple-vrm");
        if (scenario === "保存済み") persistence.save({ talkMode: "chat" });
        const listeners = new Set<() => void>();
        vi.spyOn(rtcConfigManager, "subscribe").mockImplementation((listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        });
        const modes = vi.spyOn(rtcConfigManager, "getModes").mockReturnValue(undefined);
        const app = new SincroAppController();
        app.restoreSettings(
            "simple-vrm",
            { talkMode: "chat" },
            scenario === "URL" ? { talkMode: "chat" } : {},
        );
        expect(app.getSettingsSnapshot().talkMode).toBe("chat");
        modes.mockReturnValue("failed");
        for (const listener of listeners) listener();
        expect(app.getSettingsSnapshot().talkMode).toBe("chat");
        if (scenario === "操作中") app.applySettings({ talkMode: "echo" });
        modes.mockReturnValue(scenario === "両モード" ? ["sincro", "chat"] : ["sincro"]);
        for (const listener of listeners) listener();
        expect(app.getSettingsSnapshot().talkMode).toBe(
            scenario === "初回" ? "sincro" : scenario === "操作中" ? "echo" : "chat",
        );
        if (scenario === "初回") expect(persistence.load().talkMode).toBeUndefined();
        expect(listeners.size).toBe(0);
    },
);
