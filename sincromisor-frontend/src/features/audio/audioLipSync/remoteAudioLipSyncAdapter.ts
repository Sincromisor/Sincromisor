import type { AudioLipSyncController } from "./audioLipSyncController";

/** RTCの接続世代と既存の音声要素の音量設定を、翻訳音声の再生経路へ引き継ぐ。 */
export async function attachRemoteAudioLipSync(
    controller: AudioLipSyncController,
    track: MediaStreamTrack,
    signal: AbortSignal,
): Promise<boolean> {
    const audio = document.querySelector<HTMLAudioElement>("audio#rtcAudio");
    const events = new AbortController();
    if (audio) {
        const updateVolume = () => {
            controller.setVolume(audio.volume);
            controller.setMuted(audio.muted);
        };
        updateVolume();
        audio.addEventListener("volumechange", updateVolume, {
            signal: AbortSignal.any([signal, events.signal]),
        });
    }
    track.addEventListener("ended", () => events.abort(), { signal: events.signal });
    signal.addEventListener("abort", () => events.abort(), { signal: events.signal });
    const active = await controller.attachTrack(track, signal);
    if (!active) events.abort();
    return active;
}
