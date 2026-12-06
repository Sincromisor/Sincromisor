import { afterEach, expect, it, vi } from "vitest";
import { loadSceneCatalog } from "../packages/sceneCatalog";
import { missingPackage, registeredPackages } from "../packages/sceneRegistry";

afterEach(() => vi.unstubAllGlobals());
it("不正な定義と重複を分離し、一覧の一時失敗で保存値を失わない", async () => {
    const fetcher = vi.fn(async (path: string) => {
        const body = path.endsWith("catalog.json")
            ? { version: 1, scenes: ["garden", "bad", "twice", "twice", "../outside"] }
            : path.includes("/garden/")
              ? { version: 1, id: "garden", label: "庭", art: { kind: "image", image: "art.webp" } }
              : null;
        return Response.json(body);
    });
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    await loadSceneCatalog(signal);
    expect([...registeredPackages().keys()]).toEqual(["catalog:garden"]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(missingPackage("catalog:bad")).toBe(false);
    expect(missingPackage("catalog:gone")).toBe(true);
    fetcher.mockRejectedValue(new Error("回線切断"));
    await loadSceneCatalog(signal);
    expect(registeredPackages().has("catalog:garden")).toBe(true);
});
