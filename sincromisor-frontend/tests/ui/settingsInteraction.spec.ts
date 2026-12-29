import { expect, type Page, test } from "@playwright/test";
import { selectSettingsCategory } from "./settingsLayoutAssertions";

test.use({ baseURL: "http://127.0.0.1:5173", hasTouch: true });

test.beforeEach(async ({ page }) => {
    // 操作部品の確認では機器を取得せず、一覧は空からの回復を再現する。
    await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException("UI fixture", "NotAllowedError");
        };
        navigator.mediaDevices.enumerateDevices = async () => [];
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
});

async function openBasicSettings(page: Page) {
    await expect(page.getByRole("button", { name: "開始", exact: true })).toBeVisible();
    await page.evaluate(async () => {
        const path = "/app/controller/activeSincroAppController.ts";
        const { getActiveSincroAppController } = await import(path);
        getActiveSincroAppController().dialog.close();
    });
    await page.locator("#debugMenuButton").click();
    await page.getByRole("menuitem", { name: "基本設定", exact: true }).click();
}

test("数値を打ち替え・取消し・確定でき、プリセットも反映する", async ({ page }) => {
    await page.goto("/looking-glass-vrm/");
    await openBasicSettings(page);
    await page.getByRole("combobox", { name: "基本設定 カテゴリ" }).selectOption("looking-glass");
    const height = page.getByRole("spinbutton", { name: "タイルの高さ", exact: true });
    await height.fill("");
    await expect(height).toHaveValue("");
    await height.pressSequentially("512");
    await expect(height).toHaveValue("512");
    await height.press("Enter");
    await expect(height).toHaveValue("512");
    await height.fill("999");
    await height.press("Escape");
    await expect(height).toHaveValue("512");
    await expect(page.getByRole("dialog", { name: "基本設定", exact: true })).toBeVisible();
    await height.fill("");
    await height.press("Tab");
    await expect(height).toHaveValue("512");
    await height.fill("9000");
    await height.press("Enter");
    await expect(height).toHaveValue("2048");
    const target = page.getByRole("spinbutton", { name: "注視する高さ", exact: true });
    await target.fill("");
    await target.pressSequentially("-0.5");
    await target.press("Enter");
    await expect(target).toHaveValue("-0.5");
    await page.getByRole("button", { name: "縦長", exact: true }).click();
    await expect(height).toHaveValue("640");
    await expect(target).toHaveValue("1.35");
});

test("説明は最初のクリック・タッチで開き、ホバーとEscapeでも操作できる", async ({ page }) => {
    await page.goto("/simple-vrm/");
    await page.getByRole("button", { name: "詳細設定", exact: true }).click();
    await selectSettingsCategory(page.locator("#configurationDialog"), "audio");
    const help = page.getByRole("button", { name: "にぎやかな場所向けに調整の説明を表示" });
    const tooltip = page.getByRole("tooltip");
    await help.click();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await help.tap();
    await expect(tooltip).toBeVisible();
    await page.getByRole("heading", { name: "詳細設定" }).click();
    await expect(tooltip).toHaveCount(0);
    await help.hover();
    await expect(tooltip).toBeVisible();
    await tooltip.hover();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await help.focus();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
});

test("分類の表示切り替えでフォーカスを引き継ぎ、本文入力からは奪わない", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/simple-vrm/");
    await page.getByRole("button", { name: "詳細設定", exact: true }).click();
    const tab = page.getByRole("tab", { name: "画面・保存", exact: true });
    await tab.click();
    await page.setViewportSize({ width: 320, height: 900 });
    const category = page.getByRole("combobox", { name: "詳細設定 カテゴリ" });
    await expect(category).toBeFocused();
    await expect(category).toHaveValue("screen");
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(tab).toBeFocused();
    const title = page.getByRole("textbox", { name: "タイトル", exact: true });
    await title.fill("入力を保持");
    await page.setViewportSize({ width: 320, height: 900 });
    await expect(title).toBeFocused();
    await expect(title).toHaveValue("入力を保持");
});

test("不在の選択機器を表示し、既定選択と一覧更新から回復する", async ({ page }) => {
    await page.goto("/simple-vrm/");
    await expect(page.getByRole("button", { name: "開始", exact: true })).toBeVisible();
    await page.evaluate(async () => {
        const path = "/app/settings/sincroAppSettingsModel.ts";
        const { SincroAppSettingsModel } = await import(path);
        SincroAppSettingsModel.getShared().updateSettings({
            audioInputDeviceId: "missing-audio",
            videoInputDeviceId: "missing-video",
        });
    });
    for (const [name, id] of [
        ["マイク", "missing-audio"],
        ["カメラ", "missing-video"],
    ]) {
        const field = page.getByRole("combobox", { name, exact: true });
        await expect(field).toHaveValue(id);
        await expect(field.locator("option:checked")).toContainText("未接続");
        await expect(field).toHaveAccessibleDescription(/選択中の/);
        await field.selectOption("");
        await expect(field).toHaveValue("");
    }
    await expect(page.getByRole("button", { name: "開始", exact: true })).toBeEnabled();
    // 各ボタンで新しい機器が選択可能になるまで待ってから、完了通知がないことを確かめる。
    for (const [name, kind] of [
        ["マイク", "audioinput"],
        ["カメラ", "videoinput"],
    ] as const) {
        await page.evaluate(
            ({ name, kind }) => {
                navigator.mediaDevices.enumerateDevices = async () => [
                    {
                        deviceId: kind,
                        kind,
                        label: `確認用${name}`,
                        groupId: "fixture",
                        toJSON: () => ({}),
                    },
                ];
            },
            { name, kind },
        );
        await page.getByRole("button", { name: `${name}の一覧を更新` }).click();
        const field = page.getByRole("combobox", { name, exact: true });
        await field.selectOption(kind);
        await expect(field).toHaveValue(kind);
        await expect(page.getByText("更新しました。", { exact: true })).toHaveCount(0);
    }
});

test("空の履歴とスライダーの表示単位を伝え、ファイル選択の入口を重複させない", async ({ page }) => {
    await page.goto("/simple-vrm/");
    await expect(page.getByRole("button", { name: "VRMを選ぶ" })).toBeVisible();
    await expect(page.locator('input[type="file"]')).toBeHidden();
    await openBasicSettings(page);
    await selectSettingsCategory(page.locator(".sincroControlPanel"), "camera");
    await expect(page.getByRole("slider", { name: "姿勢の反映量", exact: true })).toHaveAttribute(
        "aria-valuetext",
        /%$/,
    );
    await page.getByRole("button", { name: "基本設定を閉じる" }).click();
    await page.locator("#debugMenuButton").click();
    await page.getByRole("menuitem", { name: "会話履歴", exact: true }).click();
    await expect(page.getByText("まだ会話はありません。", { exact: true })).toBeVisible();
});

for (const fallback of [false, true]) {
    test(`説明へ斜め移動でき、狭幅と画面端でも読める（代替操作=${fallback}）`, async ({ page }) => {
        if (fallback) {
            await page.addInitScript(() => {
                Reflect.deleteProperty(HTMLButtonElement.prototype, "interestForElement");
            });
        }
        for (const width of [1440, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto("/simple-vrm/");
            for (const permanent of [false, true]) {
                if (permanent) {
                    await openBasicSettings(page);
                    await selectSettingsCategory(page.locator(".sincroControlPanel"), "audio");
                } else {
                    await page.getByRole("button", { name: "詳細設定", exact: true }).click();
                    await selectSettingsCategory(page.locator("#configurationDialog"), "audio");
                }
                const help = page.getByRole("button", {
                    name: "にぎやかな場所向けに調整の説明を表示",
                });
                const tooltip = page.getByRole("tooltip");
                // クリックやfocus()を先行させず、純粋なホバーから移動経路を確認する。
                await page.mouse.move(0, 0);
                await help.hover();
                await expect(tooltip).toBeVisible();
                const box = await tooltip.boundingBox();
                if (!box) throw new Error("Tooltip is not rendered.");
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.y).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(width);
                expect(box.y + box.height).toBeLessThanOrEqual(900);
                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 30 });
                await page.waitForTimeout(700);
                await expect(tooltip).toBeVisible();
                await help.hover();
                await help.click();
                await expect(tooltip).toBeVisible();
                await expect(help).toHaveAttribute("aria-expanded", "true");
                await page.keyboard.press("Escape");
                await expect(tooltip).toHaveCount(0);
                await expect(help).toHaveAttribute("aria-expanded", "false");
                if (permanent) {
                    await expect(
                        page.getByRole("dialog", { name: "基本設定", exact: true }),
                    ).toBeVisible();
                }
                // 高さを狭めてスクロール後の画面端でも本文を読めることを確認する。
                await page.setViewportSize({ width, height: 480 });
                await help.scrollIntoViewIfNeeded();
                await help.click();
                await expect(tooltip).toBeVisible();
                const edge = await tooltip.boundingBox();
                expect(edge?.y).toBeGreaterThanOrEqual(0);
                expect((edge?.y ?? 0) + (edge?.height ?? 0)).toBeLessThanOrEqual(480);
                await page.keyboard.press("Escape");
                await page.setViewportSize({ width, height: 900 });
            }
        }
    });
}

test("数値欄のIME確定Enterは編集を保ち、通常Enterでだけ適用する", async ({ page }) => {
    await page.goto("/looking-glass-vrm/");
    await openBasicSettings(page);
    await page.getByRole("combobox", { name: "基本設定 カテゴリ" }).selectOption("looking-glass");
    const height = page.getByRole("spinbutton", { name: "タイルの高さ", exact: true });
    const appliedHeight = () =>
        page.evaluate(async () => {
            const path = "/app/controller/activeSincroAppController.ts";
            const { getActiveSincroAppController } = await import(path);
            return getActiveSincroAppController().getSettingsSnapshot().lgTileHeight;
        });
    for (const composing of [true, false]) {
        await height.fill("512");
        await height.press("Enter");
        await height.fill("999");
        const defaultAllowed = await height.evaluate(
            (input, isComposing) =>
                input.dispatchEvent(
                    new KeyboardEvent("keydown", {
                        key: "Enter",
                        keyCode: isComposing ? 13 : 229,
                        isComposing,
                        bubbles: true,
                        cancelable: true,
                    }),
                ),
            composing,
        );
        expect(defaultAllowed).toBe(true);
        await expect(height).toBeFocused();
        await expect(height).toHaveValue("999");
        expect(await appliedHeight()).toBe(512);
        await height.press("Enter");
        await expect.poll(appliedHeight).toBe(999);
        await expect(height).not.toBeFocused();
    }
});
