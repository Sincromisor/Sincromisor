import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
    imageManifest,
    makeSceneZip,
    pixelPng,
} from "../../src/character/scene/packages/__tests__/fixtures/sceneZipFixture";
import { packageAssets, parseScenePackage } from "../../src/character/scene/packages/scenePackage";

test.use({ baseURL: process.env.SINCRO_SETTINGS_TEST_BASE_URL ?? "http://127.0.0.1:5173" });

const modulePath = "/character/scene/packages/localScenePackages.ts";

async function openFixture(page: Page) {
    await page.route("**/simple-vrm/?scene-storage-fixture", (route) =>
        route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8">' }),
    );
    await page.goto("/simple-vrm/?scene-storage-fixture");
}

function zipFor(id: string, label = id) {
    return makeSceneZip([
        ["scene.json", imageManifest(id).replace(`"label":"${id}"`, `"label":"${label}"`)],
        ["img.png", pixelPng],
    ]).toString("base64");
}

async function add(page: Page, archive: string) {
    return page.evaluate(
        async ({ archive, modulePath }) => {
            const { importLocalScenePackage } = await import(modulePath);
            return importLocalScenePackage(
                new Blob([Uint8Array.from(atob(archive), (c) => c.charCodeAt(0))]),
            );
        },
        { archive, modulePath },
    );
}

async function list(page: Page) {
    return page.evaluate(async (path) => {
        const { listLocalScenePackages } = await import(path);
        return (await listLocalScenePackages()).map((pkg: { id: string }) => pkg.id);
    }, modulePath);
}

test("個人背景を登録・再読込し、重複と保存途中失敗でも既存画像を保持する", async ({ page }) => {
    await openFixture(page);
    await add(page, zipFor("garden"));
    await add(page, zipFor("room"));
    await page.reload();
    expect(await list(page)).toEqual(["garden", "room"]);
    const stored = () =>
        page.evaluate(async (path) => {
            const { readLocalScenePackage } = await import(path);
            const pkg = await readLocalScenePackage("garden");
            return {
                label: pkg.definition.label,
                bytes: Array.from(new Uint8Array(await pkg.assets["img.png"].arrayBuffer())),
            };
        }, modulePath);
    const initial = { label: "garden", bytes: Array.from(pixelPng) };
    expect(await stored()).toEqual(initial);
    await expect(add(page, zipFor("garden", "new"))).rejects.toThrow("same ID");
    expect(await stored()).toEqual(initial);

    // IDBの書込みリクエストが成功した後にトランザクションを中止する。
    // アプリは途中成功ではなく永続化完了を待つため、半端なレコードを公開しない。
    await page.evaluate(() => {
        const original = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (...args) {
            const request = original.apply(this, args);
            request.addEventListener("success", () => this.transaction.abort());
            return request;
        };
    });
    await expect(add(page, zipFor("interrupted"))).rejects.toThrow();
    expect(await list(page)).toEqual(["garden", "room"]);
    expect(await stored()).toEqual(initial);
    await page.reload();
    await page.evaluate(async (path) => {
        const { deleteLocalScenePackage } = await import(path);
        await deleteLocalScenePackage("garden");
    }, modulePath);
    expect(await list(page)).toEqual(["room"]);
    expect(
        await page.evaluate(
            async (path) => (await import(path)).readLocalScenePackage("garden"),
            modulePath,
        ),
    ).toBeUndefined();
});

test("別タブで初期化前に始めた登録は失効し、初期化後の新規登録は保存できる", async ({
    page,
    context,
}) => {
    await openFixture(page);
    await add(page, zipFor("garden"));
    const other = await context.newPage();
    await openFixture(other);
    const held = await other.evaluateHandle(async () => {
        let release = () => {};
        const blocking = new Promise<void>((resolve) => {
            release = resolve;
        });
        await new Promise<void>((resolve) => {
            void navigator.locks.request("sincromisor:reset-generation", () => {
                resolve();
                return blocking;
            });
        });
        return release;
    });
    const pending = () =>
        other.evaluate(
            async () =>
                (await navigator.locks.query()).pending?.filter(
                    (lock) => lock.name === "sincromisor:reset-generation",
                ).length,
        );
    page.once("dialog", (dialog) => {
        expect(dialog.message()).toContain("個人背景");
        void dialog.accept();
    });
    const resetting = page.evaluate(async () => {
        const path = "/app/settings/sincroAppSettingsReset.ts";
        await (await import(path)).resetSincroAppSettings();
    });
    try {
        await expect.poll(pending).toBe(1);
        const importing = add(other, zipFor("late")).then(
            () => "saved",
            (error: Error) => error.message,
        );
        await expect.poll(pending).toBe(2);
        await held.evaluate((release) => release());
        await resetting;
        expect(await importing).toContain("cancelled");
    } finally {
        await held.evaluate((release) => release());
    }
    expect(await list(other)).toEqual([]);
    await add(other, zipFor("new"));
    expect(await list(other)).toEqual(["new"]);
});

test("同梱の窓辺全素材を登録し、再読込後も時刻と全画像を復元する", async ({ page }) => {
    await openFixture(page);
    await add(page, zipFor("garden"));
    const directory = new URL("../../public/images/scenes/", import.meta.url);
    const manifest = readFileSync(new URL("scene.json", directory), "utf8");
    const definition = parseScenePackage(JSON.parse(manifest));
    const files = packageAssets(definition).map(
        (name) => [name, readFileSync(new URL(name, directory))] as const,
    );
    await add(page, makeSceneZip([["scene.json", manifest], ...files]).toString("base64"));
    expect(await list(page)).toEqual(["garden", "window"]);
    await page.reload();
    expect(await list(page)).toEqual(["garden", "window"]);
    const stored = await page.evaluate(async (path) => {
        const { readLocalScenePackage } = await import(path);
        const { definition, assets } = await readLocalScenePackage("window");
        return {
            definition,
            sizes: Object.fromEntries(
                Object.entries<Blob>(assets).map(([name, blob]) => [name, blob.size]),
            ),
        };
    }, modulePath);
    expect(stored.definition).toEqual(definition);
    expect(stored.sizes).toEqual(
        Object.fromEntries(files.map(([name, file]) => [name, file.length])),
    );
});

test("日差し省略時の既存登録と新規登録を、未対応の定義があっても個別に扱える", async ({ page }) => {
    await openFixture(page);
    await add(page, zipFor("garden"));
    const manifest = {
        version: 1,
        id: "new",
        label: "窓辺",
        art: {
            kind: "window",
            months: "img.png",
            room: "img.png",
            aspect: 1,
            anchor: 0.5,
            inset: [0, 0, 0, 0],
            timeline: [{ from: "06:30", to: "sunset-15m" }],
        },
    };
    const saved = { ...parseScenePackage(manifest), id: "saved" };
    expect(() => parseScenePackage(saved)).toThrow();
    expect(() =>
        parseScenePackage({ ...manifest, art: { ...manifest.art, sunlight: [] } }),
    ).toThrow();
    await page.evaluate(
        async ({ saved, bytes }) => {
            const request = indexedDB.open("sincromisor-local-scenes");
            await new Promise<void>((resolve, reject) => {
                request.onsuccess = () => {
                    const db = request.result;
                    const tx = db.transaction(["definitions", "assets"], "readwrite");
                    tx.objectStore("definitions").add(saved);
                    tx.objectStore("definitions").add({ id: "unsupported", version: 2 });
                    tx.objectStore("assets").add(
                        { "img.png": new Blob([new Uint8Array(bytes)]) },
                        saved.id,
                    );
                    tx.oncomplete = () => {
                        db.close();
                        resolve();
                    };
                    tx.onabort = () => reject(tx.error);
                };
                request.onerror = () => reject(request.error);
            });
        },
        { saved, bytes: Array.from(pixelPng) },
    );
    await add(
        page,
        makeSceneZip([
            ["scene.json", JSON.stringify(manifest)],
            ["img.png", pixelPng],
        ]).toString("base64"),
    );
    expect(await list(page)).toEqual(["garden", "new", "saved"]);
    await page.reload();
    expect(await list(page)).toEqual(["garden", "new", "saved"]);
    const restored = await page.evaluate(async (path) => {
        const { readLocalScenePackage, deleteLocalScenePackage } = await import(path);
        const fresh = await readLocalScenePackage("new");
        await deleteLocalScenePackage("new");
        const old = await readLocalScenePackage("saved");
        return {
            fresh: fresh.definition,
            old: old.definition,
            bytes: Array.from(new Uint8Array(await old.assets["img.png"].arrayBuffer())),
        };
    }, modulePath);
    expect(restored).toEqual({
        fresh: parseScenePackage(manifest),
        old: saved,
        bytes: Array.from(pixelPng),
    });
    expect(await list(page)).toEqual(["garden", "saved"]);
});
