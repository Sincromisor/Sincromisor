import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import {
    convertDecodedVoice,
    convertVoiceSample,
    loadPresetVoiceSample,
} from "./voiceSampleConverter";

it("短い音声と無音を拒否する", () => {
    expect(() =>
        convertDecodedVoice({ sampleRate: 16000, channels: [new Float32Array(15999)] }),
    ).toThrow("one second");
    expect(() =>
        convertDecodedVoice({ sampleRate: 16000, channels: [new Float32Array(16000)] }),
    ).toThrow("silent");
});
it("10秒に制限し、ステレオ平均とPCM境界を保持する", () => {
    const left = new Float32Array(48000 * 11).fill(1);
    const right = new Float32Array(48000 * 11).fill(-0.5);
    const bytes = atob(convertDecodedVoice({ sampleRate: 48000, channels: [left, right] }));
    expect(bytes.length).toBe(320000);
    expect(bytes.charCodeAt(0)).toBe(0);
    expect(bytes.charCodeAt(1)).toBe(32);
    const mono = new Float32Array(16000).fill(1);
    mono[0] = -1;
    const pcm = atob(convertDecodedVoice({ sampleRate: 16000, channels: [mono] }));
    expect([...pcm.slice(0, 4)].map((value) => value.charCodeAt(0))).toEqual([0, 128, 255, 127]);
});

it.each(["female", "male"])("同梱プリセット%sをPCMへ変換する", async (preset) => {
    const file = readFileSync(
        new URL(`../../../public/media/translate-voices/${preset}.wav`, import.meta.url),
    );
    const sample = await convertVoiceSample(new Blob([new Uint8Array(file)]));
    expect(atob(sample).length).toBe(320000);
    expect(Buffer.from(sample, "base64")).toEqual(file.subarray(44));
});

it("プリセットURLはアプリのBASE_URLを基準とする", async () => {
    vi.stubEnv("BASE_URL", "/subpath/");
    const fetcher = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal("fetch", fetcher);
    try {
        await expect(loadPresetVoiceSample("female")).rejects.toThrow(
            "Voice preset could not be loaded.",
        );
        expect(fetcher).toHaveBeenCalledWith("/subpath/media/translate-voices/female.wav");
    } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    }
});
