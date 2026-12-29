import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: "http://127.0.0.1:5173" });

test("起動前後で未保存の入力を保持し、最新値を再試行して復元する", async ({ page }) => {
    await page.addInitScript(() => {
        const fixture = { fail: true };
        Object.assign(window, { savingFixture: fixture });
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (fixture.fail && key.startsWith("sincromisor:settings:")) {
                throw new DOMException("Fixture full", "QuotaExceededError");
            }
            original.call(this, key, value);
        };
    });
    await page.route("**/api/v1/RTCSignalingServer/config.json", (route) =>
        route.fulfill({
            json: {
                authMode: "disabled",
                conversationModes: ["chat", "sincro"],
                iceServers: [],
                offerURL: "/fixture/rtc",
                candidateURL: "/fixture/candidate",
            },
        }),
    );
    await page.goto("/simple-vrm/");
    await expect(page.getByRole("alert", { name: "重要な通知" })).toBeHidden();
    await page.getByRole("button", { name: "詳細設定", exact: true }).click();
    await page.getByRole("tab", { name: "画面・保存" }).click();
    const title = page.getByRole("textbox", { name: "タイトル", exact: true });
    await title.fill("未保存の入力");
    await expect(title).toBeFocused();
    await expect(page.getByRole("alert")).toContainText("設定が未保存です");
    await title.fill("最新の入力");
    await page.evaluate(async () => {
        const path = "/app/controller/activeSincroAppController.ts";
        const { getActiveSincroAppController } = await import(path);
        getActiveSincroAppController().dialog.close();
    });
    await page.locator("#debugMenuButton").click();
    await page.getByRole("menuitem", { name: "基本設定" }).click();
    await page.getByRole("tab", { name: "画面・保存" }).click();
    await expect(title).toHaveValue("最新の入力");
    await expect(page.getByRole("alert")).toContainText("設定が未保存です");
    await page.evaluate(() => {
        (window as unknown as { savingFixture: { fail: boolean } }).savingFixture.fail = false;
    });
    await page.getByRole("button", { name: "保存を再試行" }).click();
    await expect(page.getByRole("alert")).toBeHidden();
    await page.reload();
    await page.getByRole("button", { name: "詳細設定", exact: true }).click();
    await page.getByRole("tab", { name: "画面・保存" }).click();
    await expect(title).toHaveValue("最新の入力");
    await expect(page.getByRole("button", { name: "保存を再試行" })).toBeHidden();
});

test("保存した会話モードを配置変更後も保持し、自分で選び直せる", async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem(
            "sincromisor:settings:simple-vrm",
            JSON.stringify({ version: 1, settings: { talkMode: "sincro" } }),
        );
    });
    let modes = ["chat", "sincro"];
    await page.route("**/api/v1/RTCSignalingServer/config.json", (route) =>
        route.fulfill({
            json: {
                authMode: "disabled",
                iceServers: [],
                conversationModes: modes,
                offerURL: "/fixture/rtc",
                candidateURL: "/fixture/candidate",
            },
        }),
    );
    await page.goto("/simple-vrm/");
    const sincro = page.getByRole("radio", { name: "キャラクターになる", exact: true });
    const chat = page.getByRole("radio", { name: "キャラクターと話す", exact: true });
    await expect(sincro).toBeEnabled();
    await expect(sincro).toBeChecked();

    // 起動前に配置が変わっても、復元した設定を書き換えず、ダイアログで選び直す。
    modes = ["chat"];
    await page.getByRole("button", { name: "開始", exact: true }).click();
    await expect(sincro).toBeDisabled();
    await expect(sincro).toBeChecked();
    await expect(page.getByRole("button", { name: "開始できません" })).toBeDisabled();
    await expect(
        page.getByText(/この配置では「キャラクターになる」を利用できません/),
    ).toBeVisible();
    await expect(chat).toBeEnabled();
    const saved = () =>
        page.evaluate(
            () =>
                JSON.parse(localStorage.getItem("sincromisor:settings:simple-vrm") ?? "{}").settings
                    .talkMode,
        );
    expect(await saved()).toBe("sincro");
    await page.getByText("音声診断", { exact: true }).click();
    await expect(page.getByRole("radio", { name: "入力音声を折り返す" })).toBeEnabled();
    await expect(page.getByRole("radio", { name: "サンプル音声を繰り返す" })).toBeEnabled();

    await chat.check();
    await expect.poll(saved).toBe("chat");
    await expect(page.getByRole("button", { name: "開始", exact: true })).toBeEnabled();
    modes = ["chat", "sincro"];
    await page.getByRole("button", { name: "会話モードを再確認" }).click();
    await expect(sincro).toBeEnabled();
    await expect(chat).toBeChecked();
});
