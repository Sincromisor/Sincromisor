import type { WLipSyncAudioNode } from "wlipsync";
import { frontendLogger } from "../../../shared/logging/appLogger";
import { type AudioLipSyncFrame, clampAudioWeight, toAudioLipSyncFrame } from "./audioLipSyncFrame";

/** 受信音声の解析と遅延再生を所有する。受信トラック自体の停止はRTC側に委ねる。 */
export class AudioLipSyncController {
    private context?: AudioContext;
    private source?: MediaStreamAudioSourceNode;
    private analyzer?: WLipSyncAudioNode;
    private delay?: DelayNode;
    private gain?: GainNode;
    /**
     * Chromium系ブラウザーではリモートWebRTC音声トラックをミュート済みのaudio要素へ
     * 接続しないとMediaStreamAudioSourceNodeへ無音しか流れないため、専用シンクを保持する。
     */
    private sinkAudio?: HTMLAudioElement;
    private trackEvents?: AbortController;
    private pageEvents?: AbortController;
    private volume = 1;
    private muted = false;
    private generation = 0;
    /** ノイズゲートのヒステリシス判定に使う直前フレームの発話状態。 */
    private lastSpeaking = false;

    /** 接続開始のユーザー操作中に呼び、ブラウザーの自動再生制限に対応する。 */
    async prepare(): Promise<boolean> {
        const generation = this.generation;
        try {
            if (!this.context) {
                this.context = new AudioContext({ sampleRate: 48000 });
                this.pageEvents = new AbortController();
                window.addEventListener("pagehide", () => void this.dispose(), {
                    signal: this.pageEvents.signal,
                });
            }
            const context = this.context;
            if (!context.audioWorklet) throw new Error("AudioWorklet unavailable");
            await context.resume();
            return this.context === context;
        } catch (error) {
            frontendLogger.warn("Audio lip sync preparation failed.", { error });
            if (generation === this.generation) await this.dispose();
            return false;
        }
    }

    /**
     * 解析と再生を分岐し、推定に必要な時間をスピーカー側の遅延で補う。
     * falseの場合は呼び出し元が通常の音声要素で再生できる。
     */
    async attachTrack(track: MediaStreamTrack, signal?: AbortSignal): Promise<boolean> {
        if (signal?.aborted) return false;
        const cleanup = this.trackEvents ? this.dispose() : undefined;
        const generation = ++this.generation;
        await cleanup;
        if (generation !== this.generation || signal?.aborted) return false;
        const events = new AbortController();
        this.trackEvents = events;
        signal?.addEventListener("abort", () => void this.dispose(), { signal: events.signal });
        if (!(await this.prepare())) return false;
        const context = this.context;
        if (!context || events.signal.aborted) return false;
        track.addEventListener("ended", () => void this.dispose(), { signal: events.signal });
        try {
            if (track.readyState === "ended") throw new Error("Audio track ended");
            // 非対応環境でもモジュール評価時にAudioWorkletNodeを参照しないよう遅延読み込みする。
            const { createWLipSyncNode, parseBinaryProfile } = await import("wlipsync");
            const response = await fetch(`${import.meta.env.BASE_URL}wlipsync/profile.bin`, {
                signal: events.signal,
            });
            if (!response.ok) throw new Error("Lip sync profile request failed");
            const profile = parseBinaryProfile(await response.arrayBuffer());
            if (events.signal.aborted) return false;
            const analyzer = await createWLipSyncNode(context, profile);
            if (events.signal.aborted) {
                analyzer.port.close();
                analyzer.disconnect();
                return false;
            }
            this.analyzer = analyzer;
            const stream = new MediaStream([track]);
            this.attachChromiumWebRtcAudioSink(stream);
            this.source = context.createMediaStreamSource(stream);
            this.delay = context.createDelay();
            this.delay.delayTime.value = 0.06;
            this.gain = context.createGain();
            this.updateGain();
            this.source.connect(analyzer);
            this.source.connect(this.delay);
            this.delay.connect(this.gain);
            this.gain.connect(context.destination);
            return true;
        } catch (error) {
            if (!events.signal.aborted) {
                frontendLogger.warn("Audio lip sync initialization failed.", { error });
                await this.dispose();
            }
            return false;
        }
    }

    /** 再生音量のみ変更し、解析入力は維持する。 */
    setVolume(volume: number): void {
        this.volume = clampAudioWeight(volume);
        this.updateGain();
    }

    /** 消音中も受信音声の解析を継続する。 */
    setMuted(muted: boolean): void {
        this.muted = muted;
        this.updateGain();
    }

    /** 描画時点の推定を返す。未接続や停止中は閉口し、ヒステリシス状態を初期化する。 */
    readFrame(): AudioLipSyncFrame {
        if (this.context?.state !== "running" || !this.analyzer) {
            this.lastSpeaking = false;
            return toAudioLipSyncFrame({}, 0, { wasSpeaking: false });
        }
        const frame = toAudioLipSyncFrame(this.analyzer.weights, this.analyzer.volume, {
            wasSpeaking: this.lastSpeaking,
        });
        this.lastSpeaking = frame.speaking;
        return frame;
    }

    /** 接続終了・差し替え・ページ離脱時に解析と再生を停止する。 */
    async dispose(): Promise<void> {
        this.generation += 1;
        this.lastSpeaking = false;
        this.trackEvents?.abort();
        this.trackEvents = undefined;
        this.pageEvents?.abort();
        this.pageEvents = undefined;
        this.source?.disconnect();
        this.analyzer?.disconnect();
        this.analyzer?.port.close();
        this.delay?.disconnect();
        this.gain?.disconnect();
        this.releaseChromiumWebRtcAudioSink();
        this.source = undefined;
        this.analyzer = undefined;
        this.delay = undefined;
        this.gain = undefined;
        const context = this.context;
        this.context = undefined;
        try {
            if (context && context.state !== "closed") await context.close();
        } catch (error) {
            frontendLogger.warn("Audio lip sync context release failed.", { error });
        }
    }

    private updateGain(): void {
        if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
    }

    /** ChromiumのWebRTC→WebAudio無音不具合を避けるため、消音audio要素でデコードを駆動する。 */
    private attachChromiumWebRtcAudioSink(stream: MediaStream): void {
        if (typeof Audio === "undefined") return;
        try {
            const sink = new Audio();
            sink.muted = true;
            sink.autoplay = true;
            sink.srcObject = stream;
            this.sinkAudio = sink;
            void sink.play().catch((error: unknown) => {
                frontendLogger.warn("Muted WebRTC audio sink play failed.", { error });
            });
        } catch (error) {
            frontendLogger.warn("Muted WebRTC audio sink setup failed.", { error });
        }
    }

    /** 専用シンクを停止し、受信ストリーム参照を解放する。 */
    private releaseChromiumWebRtcAudioSink(): void {
        const sink = this.sinkAudio;
        this.sinkAudio = undefined;
        if (!sink) return;
        try {
            sink.pause();
            sink.srcObject = new MediaStream();
        } catch (error) {
            frontendLogger.warn("Muted WebRTC audio sink release failed.", { error });
        }
    }
}
