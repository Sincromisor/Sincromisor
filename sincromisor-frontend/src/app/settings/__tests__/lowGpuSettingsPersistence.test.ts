import { afterEach, describe, expect, it, vi } from "vitest";
import { documentSchema } from "../sincroAppSettingsDocument";
import { SincroAppSettingsModel } from "../sincroAppSettingsModel";
import {
    SincroAppSettingsPersistence,
    sincroSettingsStorageKey,
} from "../sincroAppSettingsPersistence";

function stubLocalStorage() {
    const store = new Map<string, string>();
    const localStorage = {
        getItem: vi.fn((key: string) => store.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
            store.set(key, value);
        }),
    };
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
    return localStorage;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("MediaPipe委譲とVRM省GPU設定の保存・復元", () => {
    it("既定値は双方autoであり、SincroAppSettingsPersistence経由で保存・再読込できる", () => {
        stubLocalStorage();
        const model = new SincroAppSettingsModel();
        expect(model.getSetting("mediaPipeDelegate")).toBe("auto");
        expect(model.getSetting("vrmQualityMode")).toBe("auto");

        const persistence = new SincroAppSettingsPersistence("simple-vrm");
        persistence.save({
            mediaPipeDelegate: "cpu",
            vrmQualityMode: "low-gpu",
        });

        const reloaded = new SincroAppSettingsPersistence("simple-vrm").load();
        expect(reloaded.mediaPipeDelegate).toBe("cpu");
        expect(reloaded.vrmQualityMode).toBe("low-gpu");

        model.updateSettings(reloaded, "restore");
        expect(model.getSetting("mediaPipeDelegate")).toBe("cpu");
        expect(model.getSetting("vrmQualityMode")).toBe("low-gpu");
    });

    it("新設定を含まない旧形式データや未知の保存値は既定値autoへ安全に復元する", () => {
        const local = stubLocalStorage();
        // 旧形式（mediaPipeDelegate / vrmQualityMode 未記載）
        local.setItem(
            sincroSettingsStorageKey("simple-vrm"),
            JSON.stringify({ version: 1, settings: { titleText: "Legacy" } }),
        );
        const legacyLoaded = new SincroAppSettingsPersistence("simple-vrm").load();
        const legacyModel = new SincroAppSettingsModel();
        legacyModel.updateSettings(legacyLoaded, "restore");
        expect(legacyModel.getSetting("titleText")).toBe("Legacy");
        expect(legacyModel.getSetting("mediaPipeDelegate")).toBe("auto");
        expect(legacyModel.getSetting("vrmQualityMode")).toBe("auto");

        // 未知の保存値は項目単位で破棄される
        const parsed = documentSchema.parse({
            version: 1,
            settings: {
                mediaPipeDelegate: "invalid-delegate",
                vrmQualityMode: "ultra-turbo",
            },
        });
        expect(parsed.settings.mediaPipeDelegate).toBeUndefined();
        expect(parsed.settings.vrmQualityMode).toBeUndefined();

        const rawPatch: Record<string, unknown> = {
            mediaPipeDelegate: "invalid",
            vrmQualityMode: "invalid",
        };
        const model = new SincroAppSettingsModel();
        model.updateSettings(rawPatch);
        expect(model.getSetting("mediaPipeDelegate")).toBe("auto");
        expect(model.getSetting("vrmQualityMode")).toBe("auto");
    });
});
