import { afterEach, expect, it, vi } from "vitest";
import { frontendLogger } from "../../../shared/logging/appLogger";
import { SincroRTCConfigManager } from "../sincroRtcConfigManager";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("取得中の要求は共有し、失敗や配置切替の後は新しい設定を通知する", async () => {
    const config = {
        authMode: "disabled" as const,
        offerURL: "/offer",
        candidateURL: "/candidate",
        iceServers: [],
        conversationModes: ["chat"],
    };
    const both = { ...config, authMode: "passkey" as const, conversationModes: ["chat", "sincro"] };
    const fetchMock = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockResolvedValueOnce(Response.json(config))
        .mockResolvedValueOnce(Response.json(both));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const diagnostic = vi.spyOn(frontendLogger, "diagnostic").mockImplementation(() => {});
    const manager = new SincroRTCConfigManager();
    const listener = vi.fn();
    const unsubscribe = manager.subscribe(listener);
    const first = manager.getConfig();
    expect(manager.getConfig()).toBe(first);
    await expect(first).rejects.toThrow("unavailable");
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith("signaling", "failed");
    expect(manager.getModes()).toBe("failed");
    await expect(manager.getConfig()).resolves.toEqual(config);
    expect(manager.getModes()).toEqual(["chat"]);
    unsubscribe();
    await expect(manager.getConfig()).resolves.toEqual(both);
    expect(manager.getModes()).toEqual(["chat", "sincro"]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ cache: "no-store" }),
    );
});
