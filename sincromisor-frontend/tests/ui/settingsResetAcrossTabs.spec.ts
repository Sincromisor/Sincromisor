import { expect, type Page, test } from "@playwright/test";

test.use({ baseURL: process.env.SINCRO_SETTINGS_TEST_BASE_URL ?? "http://127.0.0.1:5173" });

const settingsKey = "sincromisor:settings:simple-vrm";

async function openStorageFixture(page: Page) {
    // 既存のViteのモジュールを使い、アプリの起動やRTC接続を伴わずに保存APIを検証する。
    await page.route("**/simple-vrm/?storage-fixture", (route) =>
        route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8">' }),
    );
    await page.goto("/simple-vrm/?storage-fixture");
}

test("別タブの旧設定とVRMを除去し、初期化後の新規保存を受け付ける", async ({ context, page }) => {
    await openStorageFixture(page);
    await page.evaluate(async (key) => {
        localStorage.setItem(
            key,
            JSON.stringify({ version: 1, settings: { titleText: "初期化前" } }),
        );
        const cache = await caches.open("file-cache");
        await cache.put("sincroVrmFile", new Response("旧VRM"));
        await cache.put("sincroVrmThumbnail", new Response("旧画像"));
    }, settingsKey);

    const other = await context.newPage();
    await openStorageFixture(other);
    const previous = await other.evaluateHandle(async () => {
        const settingsModule = "/app/settings/sincroAppSettingsPersistence.ts";
        const vrmModule = "/features/dialog/model/dialogVrmFileService.ts";
        const { SincroAppSettingsPersistence } = await import(settingsModule);
        const { DialogVrmFileService } = await import(vrmModule);
        const settings = new SincroAppSettingsPersistence("simple-vrm");
        const files = new DialogVrmFileService();
        return {
            settings,
            files,
            title: settings.load().titleText,
            vrm: await (await files.loadVrmFileBlob())?.text(),
        };
    });
    expect(await previous.evaluate(({ title, vrm }) => ({ title, vrm }))).toEqual({
        title: "初期化前",
        vrm: "旧VRM",
    });

    // 先に確保したロックで、初期化と選択を順に待たせる。選択はまだ旧世代を読める。
    const lockKey = "sincromisor:reset-generation";
    const unblock = await other.evaluateHandle(async (key) => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        await new Promise<void>((resolve) => {
            void navigator.locks.request(key, () => {
                resolve();
                return held;
            });
        });
        return release;
    }, lockKey);
    const pendingCount = () =>
        other.evaluate(
            async (key) =>
                (await navigator.locks.query()).pending?.filter((lock) => lock.name === key).length,
            lockKey,
        );

    page.once("dialog", (dialog) => dialog.accept());
    const resetting = page.evaluate(async () => {
        const module = "/app/settings/sincroAppSettingsReset.ts";
        const { resetSincroAppSettings } = await import(module);
        await resetSincroAppSettings();
    });
    try {
        await expect.poll(pendingCount).toBe(1);
        const pendingSelection = previous.evaluate(({ files }) =>
            files.saveVrmFile(new File(["旧世代に選択したVRM"], "old.vrm")).then(
                () => "saved",
                (error: Error) => error.message,
            ),
        );
        await expect.poll(pendingCount).toBe(2);
        await unblock.evaluate((release) => release());
        await resetting;
        expect(await pendingSelection).toContain("cancelled");
    } finally {
        await unblock.evaluate((release) => release());
    }
    expect(await other.evaluate((key) => localStorage.getItem(key), settingsKey)).toBeNull();

    const firstEdit = await previous.evaluate(async ({ settings, files }, key) => {
        settings.save({ characterMotionScale: 1 });
        await files.saveVrmThumbnailBlob(new Blob(["初期化後に変換完了した旧画像"]));
        return {
            settings: JSON.parse(localStorage.getItem(key) ?? "{}").settings,
            oldModel: await files.loadVrmFileBlob(),
            oldImage: await files.loadVrmThumbnailBlob(),
        };
    }, settingsKey);
    expect(firstEdit).toEqual({
        settings: { characterMotionScale: 1 },
        oldModel: undefined,
        oldImage: undefined,
    });

    const nextModel = await previous.evaluate(async ({ files }) => {
        await files.saveVrmFile(new File(["新VRM"], "new.vrm"));
        await files.saveVrmThumbnailBlob(new Blob(["新画像"]));
        return {
            model: await (await files.loadVrmFileBlob())?.text(),
            image: await (await files.loadVrmThumbnailBlob())?.text(),
        };
    });
    expect(nextModel).toEqual({ model: "新VRM", image: "新画像" });
});
