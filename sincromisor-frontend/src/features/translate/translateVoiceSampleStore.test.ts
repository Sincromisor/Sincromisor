import { afterEach, expect, it, vi } from "vitest";
import {
    clearTranslateVoiceSample,
    loadTranslateVoiceSample,
    saveTranslateVoiceSample,
} from "./translateVoiceSampleStore";

afterEach(() => vi.unstubAllGlobals());
it("IndexedDBが利用できない場合は見本を保持しない", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(saveTranslateVoiceSample(btoa("a".repeat(32000)))).rejects.toThrow("unavailable");
    await expect(loadTranslateVoiceSample()).resolves.toBeUndefined();
    await expect(clearTranslateVoiceSample()).resolves.toBeUndefined();
});

it("保存・復元・削除をトランザクション完了後に反映する", async () => {
    let value: unknown;
    const db = {
        close: vi.fn(),
        transaction: () => {
            const tx = {
                oncomplete: () => {},
                objectStore: () => ({
                    put: (sample: string) => {
                        value = sample;
                        queueMicrotask(() => tx.oncomplete());
                        return { result: undefined };
                    },
                    get: () => {
                        queueMicrotask(() => tx.oncomplete());
                        return { result: value };
                    },
                    delete: () => {
                        value = undefined;
                        queueMicrotask(() => tx.oncomplete());
                        return { result: undefined };
                    },
                }),
            };
            return tx;
        },
    };
    vi.stubGlobal("indexedDB", {
        open: () => {
            const request = { result: db, onsuccess: () => {} };
            queueMicrotask(() => request.onsuccess());
            return request;
        },
    });
    const sample = btoa("b".repeat(32000));
    await saveTranslateVoiceSample(sample);
    expect(await loadTranslateVoiceSample()).toBe(sample);
    await clearTranslateVoiceSample();
    expect(await loadTranslateVoiceSample()).toBeUndefined();
    expect(db.close).toHaveBeenCalledTimes(4);
});
