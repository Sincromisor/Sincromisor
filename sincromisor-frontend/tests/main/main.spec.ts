import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: "http://127.0.0.1:5173" });

test.describe("トップの挨拶", () => {
    test.use({ timezoneId: "Asia/Tokyo" });

    test("ページを開いたまま日付をまたいで四つの挨拶が切り替わる", async ({ page }) => {
        await page.clock.install({ time: new Date("2026-01-01T22:59:00+09:00") });
        await page.clock.pauseAt(new Date("2026-01-01T22:59:59+09:00"));
        await page.setViewportSize({ width: 320, height: 900 });
        await page.goto("/");
        const greeting = page.locator(".greeting");
        await expect(greeting).toHaveText("こんばんは!");
        await page.clock.fastForward(1000);
        await expect(greeting).toHaveText("おやすみ!");
        await expect(greeting).toBeInViewport({ ratio: 1 });
        await page.clock.fastForward("05:59:59");
        await expect(greeting).toHaveText("おやすみ!");
        await page.clock.fastForward(1000);
        await expect(greeting).toHaveText("おはよう!");
        await page.clock.fastForward("06:00:00");
        await expect(greeting).toHaveText("こんにちは!");
        await expect(greeting).toBeInViewport({ ratio: 1 });
        await page.clock.fastForward("06:00:00");
        await expect(greeting).toHaveText("こんばんは!");
    });
});

// 起動済みサーバーに対して、トップの配信素材と画面幅ごとの選択操作を確認する。
test("画面幅を変えても画像と二つの入口を表示し、案内を開ける", async ({ page }) => {
    await page.route("**/api/v1/auth/me", (route) =>
        route.fulfill({
            json: { mode: "disabled", initialized: false, authenticated: false, user: null },
        }),
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
        if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.goto("/");
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
    for (const area of ["header", "footer"]) {
        const brand = page.locator(area).getByRole("link", { name: "Sincromisor トップ" });
        const logo = brand.getByRole("img", { name: "Sincromisor" });
        await expect(logo).toHaveAttribute("src", "/logo.svg");
        await expect(logo).toBeVisible();
        await logo.evaluate((image: HTMLImageElement) => image.decode());
    }
    const portrait = page.locator(".character-image");
    await expect(portrait).toHaveAttribute("src", "/images/main/character.png");
    expect(await portrait.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1024);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    await expect(page.locator("dialog")).toHaveCount(0);
    for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        await expect(portrait).toBeInViewport({ ratio: 1 });
        const talk = page.getByRole("link", { name: /キャラクターと\s*話す/ });
        const sincro = page.getByRole("link", { name: /キャラクターに\s*なる/ });
        await expect(talk).toBeVisible();
        await expect(sincro).toBeVisible();
        await expect(talk).toHaveAccessibleDescription(/声で答えてくれます/);
        await expect(sincro).toHaveAccessibleDescription(/その子の声で読み上げます/);
    }
    await page.getByRole("link", { name: "よくある質問" }).click();
    await page.getByText("自分のキャラクターを使えますか？").click();
    await expect(page.getByText(/VRM 1.0形式のモデル/)).toBeVisible();
    await expect(page.getByRole("link", { name: "360度カメラ（実験的）" })).toHaveAttribute(
        "href",
        "/vrm360/",
    );
    await expect(
        page.getByRole("link", { name: "Looking Glass（専用機器が必要）" }),
    ).toHaveAttribute("href", "/looking-glass-vrm/");
    await expect(page.getByRole("link", { name: "GitHub" })).toHaveAttribute(
        "href",
        "https://github.com/Sincromisor/Sincromisor",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(
        await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
    ).toBe("auto");
    await expect(page.locator("header .auth-nav")).toHaveCount(0);
    await expect(page.locator("#sound .admin-only-note")).toHaveCount(0);
    expect(errors).toEqual([]);
});

test("passkey モード時はトップページに認証導線と非管理者向け音声診断注記を表示する", async ({
    page,
}) => {
    await page.route("**/api/v1/auth/me", (route) =>
        route.fulfill({
            json: { mode: "passkey", initialized: true, authenticated: false, user: null },
        }),
    );
    await page.goto("/");
    const authNav = page.locator("header nav.auth-nav");
    await expect(authNav.getByRole("link", { name: "サインイン" })).toHaveAttribute(
        "href",
        "/auth/",
    );
    await expect(page.locator("#sound .admin-only-note")).toContainText("管理者専用");
    for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }

    await page.unroute("**/api/v1/auth/me");
    await page.route("**/api/v1/auth/me", (route) =>
        route.fulfill({
            json: {
                mode: "passkey",
                initialized: true,
                authenticated: true,
                user: { user_id: "usr-admin", display_name: "管理者", role: "admin" },
            },
        }),
    );
    await page.goto("/");
    await expect(authNav.getByRole("link", { name: "Passkey 管理" })).toHaveAttribute(
        "href",
        "/auth/",
    );
    await expect(authNav.getByRole("link", { name: "管理者コンソール" })).toHaveAttribute(
        "href",
        "/admin/",
    );
    await expect(page.locator("#sound .admin-only-note")).toHaveCount(0);
});

test("体験と音声診断のリンクから選んだ設定へ直接進む", async ({ page }) => {
    // Vite単体では設定APIがないため、移動先で両方の会話モードを選び直せる構成を再現する。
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
    const setting = (value: string) =>
        page.getByRole("dialog").locator(`input[type="radio"][value="${value}"]`);
    for (const [mode, name] of [
        ["chat", /キャラクターと\s*話す/],
        ["sincro", /キャラクターに\s*なる/],
        ["echo", "入力音声を折り返す"],
        ["playback", "サンプル音声を繰り返す"],
    ] as const) {
        await page.goto("/index.html");
        if (mode === "echo" || mode === "playback") {
            await page.getByRole("link", { name: "音声診断" }).click();
            await expect(page.getByRole("link", { name })).toBeInViewport();
        }
        await page.getByRole("link", { name }).press("Enter");
        await expect(page).toHaveURL(`/simple-vrm/?talkMode=${mode}`);
        await expect(setting(mode)).toBeChecked();
        await expect(setting(mode)).toBeVisible();
        await setting(mode === "chat" ? "sincro" : "chat").check();
    }
    // 保存はロック取得後に行うため、書き込み完了を待ってからページを離れる。
    await setting("sincro").check();
    await expect
        .poll(() => page.evaluate(() => localStorage.getItem("sincromisor:settings:simple-vrm")))
        .toContain('"talkMode":"sincro"');
    // URLの選択を表示しても保存値は変えず、未指定・不正値では最後の利用者入力へ戻す。
    await page.goto("/simple-vrm/?talkMode=chat");
    await expect(setting("chat")).toBeChecked();
    for (const query of ["", "?talkMode=invalid"]) {
        await page.goto(`/simple-vrm/${query}`);
        await expect(setting("sincro")).toBeChecked();
    }
    // このテストで作った設定だけを消し、保存値のない初回起動も確認する。
    await page.evaluate(() => localStorage.removeItem("sincromisor:settings:simple-vrm"));
    for (const query of ["", "?talkMode=invalid"]) {
        await page.goto(`/simple-vrm/${query}`);
        await expect(setting("chat")).toBeChecked();
    }
});
