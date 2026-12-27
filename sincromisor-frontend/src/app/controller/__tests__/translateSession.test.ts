import { expect, it, vi } from "vitest";
import type { TranslateEvent } from "../../../features/translate/translateTypes";
import { resolveTranslateSettings, TranslateSession } from "../translateSession";

it("自分の声では見本音声を送信しない", async () => {
    expect(
        await resolveTranslateSettings({
            translateDirection: "en2ja",
            translateVoicePreset: "self",
        }),
    ).toEqual({
        direction: "en2ja",
        voice_preset: "self",
    });
});

it("話し終え要求の後、完了通知から200ms待って終了する", () => {
    vi.useFakeTimers();
    try {
        const session = new TranslateSession();
        const client = {
            sendTranslateFinish: vi.fn(),
            translateEventCallback: (_event: TranslateEvent) => {},
        };
        const end = vi.fn();
        session.bind(client, end);
        session.finish();
        expect(client.sendTranslateFinish).toHaveBeenCalledOnce();
        client.translateEventCallback({ type: "translate_status", status: "done" });
        vi.advanceTimersByTime(199);
        expect(end).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(end).toHaveBeenCalledOnce();
        session.bind(client, end);
        client.translateEventCallback({ type: "translate_status", status: "done" });
        session.clear();
        vi.advanceTimersByTime(200);
        expect(end).toHaveBeenCalledOnce();
    } finally {
        vi.useRealTimers();
    }
});

it("未登録のカスタム見本では初回Offerを作らない", async () => {
    await expect(
        resolveTranslateSettings({ translateDirection: "ja2en", translateVoicePreset: "custom" }),
    ).rejects.toThrow("Custom voice sample is missing.");
});

it("異常終了では末尾再生待ちと終了要求を取り消す", () => {
    vi.useFakeTimers();
    try {
        const session = new TranslateSession();
        const client = {
            sendTranslateFinish: vi.fn(),
            translateEventCallback: (_event: TranslateEvent) => {},
        };
        const end = vi.fn();
        session.bind(client, end);
        client.translateEventCallback({ type: "translate_status", status: "done" });
        client.translateEventCallback({
            type: "translate_status",
            status: "error",
            code: "engine_error",
        });
        vi.advanceTimersByTime(200);
        expect(end).not.toHaveBeenCalled();
        expect(() => session.finish()).toThrow("Translate session is unavailable.");
    } finally {
        vi.useRealTimers();
    }
});
