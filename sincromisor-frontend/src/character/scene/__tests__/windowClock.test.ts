import { afterEach, expect, it, vi } from "vitest";
import { subscribeWindowClock } from "../windowClock";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it("背景と照明は1つの予約を共有し、非表示・最後の購読解除で停止する", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
    const doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", doc);
    const background = vi.fn();
    const light = vi.fn();
    const stopBackground = subscribeWindowClock(background);
    const stopLight = subscribeWindowClock(light);
    try {
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(1000);
        expect(background).toHaveBeenCalledOnce();
        expect(light).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(300_000);
        expect(background).toHaveBeenCalledTimes(2);
        expect(light).toHaveBeenCalledTimes(2);
        doc.hidden = true;
        doc.dispatchEvent(new Event("visibilitychange"));
        expect(vi.getTimerCount()).toBe(0);
        stopLight();
        doc.hidden = false;
        doc.dispatchEvent(new Event("visibilitychange"));
        expect(background).toHaveBeenCalledTimes(3);
        expect(light).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(1);
    } finally {
        stopLight();
        stopBackground();
    }
    expect(vi.getTimerCount()).toBe(0);
});
