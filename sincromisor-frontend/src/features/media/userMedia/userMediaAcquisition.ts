import { frontendLogger } from "../../../shared/logging/appLogger";
import { diagnosticReason } from "../../../shared/logging/browserDiagnostics";
import type { UserMediaAudioProcessor } from "../vad/userMediaAudioProcessor";
import {
    acquireRawAudioTrack,
    installMediaStreamTracks,
    stopPreviousAudioTracks,
} from "./userMediaTrackLifecycle";

import { MicrophoneEndedError } from "./userMediaTypes";

/** 機器所有者が通知する使用状態。取得要求中とliveトラックの使用を区別する。 */
export type MediaUsageState = "idle" | "requesting" | "active";

/** 音声の取得世代と元・加工済みトラックを所有し、終了後の後着結果を解放する。 */
export class UserMediaAcquisition {
    audioTrack?: MediaStreamTrack;
    videoTrack?: MediaStreamTrack;
    private rawAudioTrack?: MediaStreamTrack;
    /** ブラウザーの音声制約は加工前の実マイクトラックへ適用する。 */
    get rawTrack(): MediaStreamTrack | undefined {
        return this.rawAudioTrack;
    }
    private generation = 0;
    private onInputFailure?: (error: unknown) => void;
    private readonly ownedTracks = new Set<MediaStreamTrack>();
    private onUsage: (state: MediaUsageState) => void = () => {};

    constructor(private readonly processor: UserMediaAudioProcessor) {}

    /** 実際の取得開始・トラック受理・終了をアプリの使用表示へ伝える。 */
    setUsageCallback(callback: (state: MediaUsageState) => void): void {
        this.onUsage = callback;
    }

    /** コールバックAPIの取得を現在世代へ限定し、旧世代の失敗も通知しない。 */
    acquire(options: {
        config: MediaStreamConstraints;
        onAudio: (track: MediaStreamTrack) => void;
        onVideo: (track: MediaStreamTrack) => void;
        onError: (error: unknown) => void;
    }): void {
        this.close();
        this.onInputFailure = options.onError;
        const generation = this.generation;
        this.onUsage("requesting");
        // API不在など同期的な取得失敗も、同じ現在世代の結果として返す。
        void Promise.resolve()
            .then(() => {
                if (generation !== this.generation) {
                    throw new DOMException("Media acquisition cancelled", "AbortError");
                }
                return navigator.mediaDevices.getUserMedia(options.config);
            })
            .then(async (stream) => {
                if (generation !== this.generation) {
                    for (const track of stream.getTracks()) track.stop();
                    return;
                }
                for (const track of stream.getTracks()) this.ownedTracks.add(track);
                if (
                    options.config.audio &&
                    !stream.getTracks().some((track) => track.kind === "audio")
                ) {
                    throw new Error("Media acquisition returned no audio track");
                }
                await installMediaStreamTracks({
                    mediaStream: stream,
                    processAudioTrack: (track) => this.processor.buildProcessedAudioTrack(track),
                    onRawAudioTrack: (track) => {
                        this.rawAudioTrack = track;
                        this.observeUsage(track);
                    },
                    onProcessedAudioTrack: (track) => {
                        if (generation !== this.generation) {
                            track.stop();
                            return;
                        }
                        this.ownedTracks.add(track);
                        this.audioTrack = track;
                        options.onAudio(track);
                    },
                    onVideoTrack: (track) => {
                        if (generation !== this.generation) {
                            track.stop();
                            return;
                        }
                        this.videoTrack = track;
                        options.onVideo(track);
                    },
                });
            })
            .catch((error: unknown) => {
                if (generation !== this.generation) return;
                frontendLogger.diagnostic("microphone", diagnosticReason(error));
                frontendLogger.error("Could not acquire media.", { error });
                this.failInput(error);
            });
    }

    /** 直列化された切替要求を受け、選択の確認から送信用トラックの引き渡しまでを同期して行う。 */
    async reacquire(
        config: MediaStreamConstraints,
        isCurrent: () => boolean,
        onReplace: (track: MediaStreamTrack) => void,
    ): Promise<void> {
        const generation = this.generation;
        const raw = await acquireRawAudioTrack(config).catch((error: unknown) => {
            // 前の加工中に選択が変わると旧入力は既に停止している。最新の取得も失敗したら明示再試行へ戻す。
            if (
                generation === this.generation &&
                isCurrent() &&
                (this.audioTrack?.readyState !== "live" ||
                    this.rawAudioTrack?.readyState !== "live")
            ) {
                this.failInput(error);
            }
            throw error;
        });
        // 加工を始めると現用のAudioContextが閉じるため、取得待ちに失効した入力はここで捨てる。
        if (generation !== this.generation || !isCurrent()) {
            raw.stop();
            return;
        }
        const previousRaw = this.rawAudioTrack;
        const previousProcessed = this.audioTrack;
        this.ownedTracks.add(raw);
        this.rawAudioTrack = raw;
        try {
            this.observeUsage(raw);
            const processed = await this.processor.buildProcessedAudioTrack(raw);
            if (generation !== this.generation) {
                processed.stop();
                raw.stop();
                throw new DOMException("Media acquisition cancelled", "AbortError");
            }
            processed.enabled = previousProcessed?.enabled ?? true;
            this.ownedTracks.add(processed);
            this.audioTrack = processed;
            stopPreviousAudioTracks(previousRaw, previousProcessed);
            if (previousRaw) this.ownedTracks.delete(previousRaw);
            if (previousProcessed) this.ownedTracks.delete(previousProcessed);
            if (!isCurrent()) {
                // 加工中に次の要求が来た場合は送信せず、停止済みの状態を次の取得判定まで残す。
                stopPreviousAudioTracks(raw, processed);
                this.processor.dispose();
                this.onUsage("idle");
                return;
            }
            onReplace(processed);
        } catch (error) {
            raw.stop();
            stopPreviousAudioTracks(previousRaw, previousProcessed);
            if (generation === this.generation) this.failInput(error);
            throw error;
        }
    }

    /** 後着結果を無効化してから元・加工済みトラックと音声処理を終了する。繰り返し可能。 */
    close(): void {
        ++this.generation;
        this.onInputFailure = undefined;
        for (const track of this.ownedTracks) track.stop();
        this.ownedTracks.clear();
        this.audioTrack = undefined;
        this.rawAudioTrack = undefined;
        this.videoTrack = undefined;
        this.processor.dispose();
        this.onUsage("idle");
    }

    /** 加工待ちも失効させてから通知する。後着した加工結果は次の入力に使わない。 */
    private failInput(error: unknown): void {
        const notify = this.onInputFailure;
        this.close();
        notify?.(error);
    }

    /** 明示停止や交換済みトラックの終了は、新しいマイクの障害として扱わない。 */
    private observeUsage(track: MediaStreamTrack): void {
        if (track.readyState === "ended") throw new MicrophoneEndedError();
        this.onUsage("active");
        track.addEventListener(
            "ended",
            () => {
                if (this.rawAudioTrack === track) this.failInput(new MicrophoneEndedError());
            },
            { once: true },
        );
    }
}
