import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { type FamilyMemoryStubHandle, startFamilyMemoryStubServer } from "./familyMemoryStubServer";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const SINCRO_RTC_DIR = resolve(REPO_ROOT, "sincromisor-server/sincro-rtc");
const FRONTEND_DIST_DIR = resolve(REPO_ROOT, "sincromisor-frontend/dist");
const ADMIN_TOKEN = "e2e-family-memory-admin-token";

type RunningRtcEnv = {
    baseUrl: string;
    bootstrapPath: string;
    stub: FamilyMemoryStubHandle;
    stop: () => Promise<void>;
};

async function findUnusedTcpPort(): Promise<number> {
    return new Promise((resolvePort, reject) => {
        const srv = createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            if (!addr || typeof addr === "string") {
                srv.close();
                reject(new Error("Failed to allocate local port."));
                return;
            }
            const { port } = addr;
            srv.close(() => resolvePort(port));
        });
    });
}

function findNonLoopbackIpv4Interface(): { name: string; address: string } {
    const interfaces = networkInterfaces();
    for (const [name, entries] of Object.entries(interfaces)) {
        for (const entry of entries ?? []) {
            if (entry.family === "IPv4" && !entry.internal) {
                return { name, address: entry.address };
            }
        }
    }
    throw new Error("No up non-loopback IPv4 interface available for sincro-rtc E2E.");
}

async function waitForAuthMeReady(baseUrl: string, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`sincro-rtc exited prematurely with code ${child.exitCode}`);
        }
        try {
            const response = await fetch(`${baseUrl}/api/v1/auth/me`);
            if (response.ok) return;
        } catch {
            // 起動待機中の接続拒否は無視して再試行する。
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error("Timed out waiting for sincro-rtc /api/v1/auth/me");
}

async function startRealSincroRtcPasskeyEnv(): Promise<RunningRtcEnv> {
    const workDir = mkdtempSync(join(tmpdir(), "sincro-passkey-e2e-"));
    const dbPath = join(workDir, "auth.db");
    const binPath = join(workDir, "sincro-rtc");

    execFileSync("go", ["build", "-o", binPath, "./cmd/sincro-rtc"], {
        cwd: SINCRO_RTC_DIR,
        stdio: "pipe",
    });

    const bootstrapOutput = execFileSync(
        binPath,
        ["auth", "create-bootstrap", "--db-path", dbPath],
        { cwd: SINCRO_RTC_DIR, encoding: "utf8" },
    );
    const pathMatch = /^path=(\/auth\/#bootstrap=\S+)$/m.exec(bootstrapOutput);
    if (!pathMatch?.[1]) {
        throw new Error(`Unexpected create-bootstrap output: ${bootstrapOutput}`);
    }
    const bootstrapPath = pathMatch[1];

    const stub = await startFamilyMemoryStubServer(ADMIN_TOKEN);
    const httpPort = await findUnusedTcpPort();
    const udpPort = await findUnusedTcpPort();
    const nic = findNonLoopbackIpv4Interface();
    const baseUrl = `http://localhost:${httpPort}`;

    const child = spawn(
        binPath,
        [
            "-http",
            `127.0.0.1:${httpPort}`,
            "-frontend-dir",
            FRONTEND_DIST_DIR,
            "-media-udp-port",
            String(udpPort),
            "-public-ipv4",
            nic.address,
            "-interface",
            nic.name,
            "-auth-mode",
            "passkey",
            "-auth-rp-id",
            "localhost",
            "-auth-origins",
            baseUrl,
            "-auth-db-path",
            dbPath,
            "-auth-agent-server-url",
            stub.url,
            "-auth-agent-admin-token",
            ADMIN_TOKEN,
        ],
        { cwd: SINCRO_RTC_DIR, stdio: "pipe" },
    );

    await waitForAuthMeReady(baseUrl, child);

    return {
        baseUrl,
        bootstrapPath,
        stub,
        stop: async () => {
            child.kill("SIGTERM");
            await new Promise<void>((r) => {
                child.once("exit", () => r());
                setTimeout(() => {
                    child.kill("SIGKILL");
                    r();
                }, 3_000);
            });
            await stub.close();
            rmSync(workDir, { recursive: true, force: true });
        },
    };
}

async function attachVirtualAuthenticator(context: BrowserContext, page: Page): Promise<void> {
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
        },
    });
}

test.describe("Passkey 認証と管理者コンソール E2E", () => {
    let env: RunningRtcEnv;

    test.beforeAll(async () => {
        env = await startRealSincroRtcPasskeyEnv();
    });

    test.afterAll(async () => {
        await env?.stop();
    });

    test("初回 Passkey 登録 → ログイン → /admin/ メンバー招待・家族記憶 CRUD → 非 admin の 403 拒否", async ({
        browser,
    }) => {
        // 1. 管理者用コンテキスト + CDP 仮想認証器で初回ブートストラップ登録
        const adminContext = await browser.newContext();
        const adminPage = await adminContext.newPage();
        await attachVirtualAuthenticator(adminContext, adminPage);

        await adminPage.goto(`${env.baseUrl}${env.bootstrapPath}`);
        await expect(
            adminPage.getByRole("heading", { name: "初回管理者の Passkey を登録" }),
        ).toBeVisible();
        expect(await adminPage.evaluate(() => window.location.hash)).toBe("");

        await adminPage.getByLabel("表示名").fill("管理者太郎");
        await adminPage.getByLabel("Passkey のラベル（任意）").fill("管理者仮想端末");
        await adminPage.getByRole("button", { name: "管理者の Passkey を登録する" }).click();

        await expect(
            adminPage.getByRole("heading", { name: "サインイン中のアカウント" }),
        ).toBeVisible();
        await expect(adminPage.getByText("管理者太郎")).toBeVisible();
        await expect(adminPage.getByText("管理者仮想端末")).toBeVisible();

        // 1b. 最後の Passkey 削除が HTTP 409 detail を解析した日本語案内で拒否されることを確認
        await adminPage.getByRole("button", { name: "削除" }).click();
        await adminPage.getByRole("button", { name: "削除する" }).click();
        await expect(adminPage.getByText(/最後の Passkey は削除できません/)).toBeVisible();

        // 1c. 自分の表示名変更（PATCH /api/v1/auth/me）を確認
        await adminPage.getByLabel("表示名").fill("管理者太郎（更新）");
        await adminPage.getByRole("button", { name: "表示名を変更" }).click();
        await expect(adminPage.getByText("表示名を更新しました。")).toBeVisible();
        await expect(adminPage.getByText("管理者太郎（更新）")).toBeVisible();

        // 2. ログアウト → ?next=/admin/ 付きサインインで管理者コンソールへ自動遷移することを確認
        await adminPage.getByRole("button", { name: "ログアウト", exact: true }).click();
        await expect(adminPage.getByRole("button", { name: "Passkey でサインイン" })).toBeVisible();
        await adminPage.goto(`${env.baseUrl}/auth/?next=%2Fadmin%2F`);
        await adminPage.getByRole("button", { name: "Passkey でサインイン" }).click();
        await expect(adminPage).toHaveURL(`${env.baseUrl}/admin/`);
        await expect(adminPage.getByRole("heading", { name: "管理者コンソール" })).toBeVisible();

        // 3. /admin/ で家族招待リンク発行・アカウント表示名編集・呼び方・続柄保存
        await adminPage.getByLabel("表示名の候補（任意）").fill("家族花子");
        await adminPage.getByRole("button", { name: "招待リンクを発行" }).click();

        const inviteUrlInput = adminPage.getByLabel("発行されたリンク URL");
        await expect(inviteUrlInput).toBeVisible();
        const inviteUrl = await inviteUrlInput.inputValue();
        expect(inviteUrl).toContain("/auth/#invite=");

        await adminPage.getByLabel("アカウント表示名").first().fill("管理者太郎（管理画面更新）");
        await adminPage.getByRole("button", { name: "表示名を保存" }).first().click();
        await expect(adminPage.getByText("アカウント表示名を更新しました。")).toBeVisible();

        await adminPage.getByLabel("呼び方").first().fill("パパ");
        await adminPage.getByLabel("続柄・関係").first().fill("父");
        await adminPage.getByRole("button", { name: "呼び方・続柄を保存" }).first().click();
        await expect(
            adminPage.getByText("家族キャラクター向けの呼び方・続柄を保存しました。"),
        ).toBeVisible();
        expect(env.stub.observedAdminUserIds.length).toBeGreaterThan(0);

        // 4. 家族記憶メンテナンスタブで作成 → 検索 → 編集 → 削除 → 51件超ページ送り
        await adminPage.getByRole("tab", { name: "家族記憶メンテナンス" }).click();
        await adminPage.getByLabel("記憶内容").fill("日曜日はカレーの日");
        await adminPage.getByRole("button", { name: "記憶を作成" }).click();
        await expect(adminPage.getByText("日曜日はカレーの日")).toBeVisible();

        await adminPage.getByLabel("検索語（FTS5）").fill("カレー");
        await adminPage.getByRole("button", { name: "検索" }).click();
        await expect(adminPage.getByText("日曜日はカレーの日")).toBeVisible();

        await adminPage.getByRole("button", { name: "編集" }).click();
        await adminPage.locator("article.adminMemoryItem textarea").fill("日曜日は特製カレーの日");
        await adminPage.getByRole("button", { name: "変更を保存" }).click();
        await expect(adminPage.getByText("日曜日は特製カレーの日")).toBeVisible();

        await adminPage.getByRole("button", { name: "削除" }).click();
        await expect(
            adminPage.getByRole("heading", { name: "記憶を削除しますか？" }),
        ).toBeVisible();
        await adminPage.getByRole("button", { name: "削除する" }).click();
        await expect(adminPage.getByText("記憶を削除しました。")).toBeVisible();
        await expect(adminPage.getByText("日曜日は特製カレーの日")).toHaveCount(0);

        env.stub.seedSharedItems(55);
        await adminPage.getByLabel("検索語（FTS5）").fill("");
        await adminPage.getByRole("button", { name: "検索" }).click();
        await expect(adminPage.getByText("全 55 件中 1〜50 件を表示")).toBeVisible();
        await adminPage.getByRole("button", { name: "次へ" }).click();
        await expect(adminPage.getByText("全 55 件中 51〜55 件を表示")).toBeVisible();
        await expect(adminPage.getByText("シード記憶 #55")).toBeVisible();

        // 5. 別コンテキスト（独立 Cookie + 独立仮想認証器）で非 admin メンバー登録 → 候補表示名プリフィル・/admin/ 403 拒否・全端末ログアウト
        const memberContext = await browser.newContext();
        const memberPage = await memberContext.newPage();
        await attachVirtualAuthenticator(memberContext, memberPage);

        await memberPage.goto(inviteUrl);
        expect(await memberPage.evaluate(() => window.location.hash)).toBe("");
        await expect(memberPage.getByLabel("表示名")).toHaveValue("家族花子");
        await memberPage.getByRole("button", { name: "Passkey を登録してサインイン" }).click();
        await expect(
            memberPage.getByRole("heading", { name: "サインイン中のアカウント" }),
        ).toBeVisible();

        await memberPage.goto(`${env.baseUrl}/admin/`);
        await expect(
            memberPage.getByRole("heading", { name: "アクセスできません（管理者権限が必要です）" }),
        ).toBeVisible();

        const forbiddenStatuses = await memberPage.evaluate(async () => {
            const usersRes = await fetch("/api/v1/admin/users", { credentials: "same-origin" });
            const memoryRes = await fetch("/api/v1/admin/family-memory/items", {
                credentials: "same-origin",
            });
            return { users: usersRes.status, memory: memoryRes.status };
        });
        expect(forbiddenStatuses).toEqual({ users: 403, memory: 403 });

        await memberPage.goto(`${env.baseUrl}/auth/`);
        // 5b. 管理者がメンバーの全セッションを強制失効するとメンバー側が未認証になることを確認
        await adminPage.getByRole("tab", { name: "メンバー管理" }).click();
        await adminPage.getByRole("button", { name: "全セッションを強制失効" }).nth(1).click();
        await adminPage.getByRole("button", { name: "すべて失効する" }).click();
        await expect(
            adminPage.getByText(/ログイン中のセッション（1 件）をすべて失効/),
        ).toBeVisible();

        await memberPage.reload();
        await expect(
            memberPage.getByRole("button", { name: "Passkey でサインイン" }),
        ).toBeVisible();
        await memberPage.getByRole("button", { name: "Passkey でサインイン" }).click();
        await expect(
            memberPage.getByRole("heading", { name: "サインイン中のアカウント" }),
        ).toBeVisible();

        await memberPage.getByRole("button", { name: "すべての端末からログアウト" }).click();
        await memberPage.getByRole("button", { name: "すべてログアウト" }).click();
        await expect(memberPage.getByText("すべての端末からログアウトしました。")).toBeVisible();

        await adminContext.close();
        await memberContext.close();
    });
});
