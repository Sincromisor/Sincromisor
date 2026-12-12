import { LinearFilter, MathUtils, SRGBColorSpace, Vector3, VideoTexture } from "three";
import { frontendLogger } from "../../shared/logging/appLogger";

/* フレーム毎の光源の情報 */
type FrameInfo = {
    frameID: number;
    x: number;
    y: number;
    lon: number;
    lat: number;
    brightness: number;
};

type VideoInfo = {
    fps: number;
    totalFrames: number;
    totalDuration: number;
    frameInfo: Array<FrameInfo>;
};

/** 動画フレーム変化時の簡易照明サンプル。未変化フレームでは前回値を再利用する。 */
export type SphereVideoLightingUpdate = {
    position: Vector3;
    intensity: number;
    changed: boolean;
};

// 360背景動画の読み込みと、動画解析結果（光源位置/照度）の参照を担当するクラス。
// VRM360Scene はこのクラスから「背景テクスチャ」と「簡易ライト推定値」を受け取る。
export class SphereVideo {
    readonly videoElement: HTMLVideoElement;
    readonly videoTexture: VideoTexture;
    private readonly videoPath: string = "/media/hls";
    private videoInfo?: VideoInfo;
    private videoType: "file" | "live";
    /** 同一動画フレームでの不要な三角関数計算とオブジェクト生成を避けるキャッシュ。 */
    private readonly cachedLightPosition = new Vector3(0, 0, 0);
    private readonly cachedLightingUpdate: SphereVideoLightingUpdate = {
        position: this.cachedLightPosition,
        intensity: 1.0,
        changed: false,
    };
    private cachedLightingFrameNo?: number;
    private hasLoadedLighting = false;
    private initialDefaultEmitted = false;
    private hlsInstance?: { destroy: () => void };
    private retryTimer?: ReturnType<typeof setTimeout>;
    private disposed = false;

    /*
        videoID: file/VIDEONAME, live/VIDEONAMEのいずれか。VIDEONAMEは動画のID。
    */
    constructor(videoID: string) {
        this.videoType = this.getVideoType(videoID);
        this.videoElement = this.createVideoElement(videoID);
        this.videoTexture = this.createVideoTexture(this.videoElement);

        /* Live配信では光源の処理は行わない */
        if (this.videoType === "file") {
            this.getVideoInfo(videoID);
        }
    }

    /** シーン破棄時に動画再生・HLS・再試行タイマー・テクスチャを解放する。 */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        if (this.retryTimer !== undefined) {
            clearTimeout(this.retryTimer);
            this.retryTimer = undefined;
        }
        this.hlsInstance?.destroy();
        this.hlsInstance = undefined;
        this.videoElement.onplay = null;
        this.videoElement.pause();
        this.videoElement.removeAttribute("src");
        this.videoElement.srcObject = null;
        this.videoTexture.dispose();
    }

    /* videoIDから、fileかliveかを判定する */
    private getVideoType(videoID: string): "file" | "live" {
        if (videoID.startsWith("file/")) {
            return "file";
        } else if (videoID.startsWith("live/")) {
            return "live";
        } else {
            throw new Error(`Invalid videoID: ${videoID}`);
        }
    }

    // 事前解析済みのフレーム光源情報を取得する（file動画のみ）。
    private async getVideoInfo(videoID: string): Promise<void> {
        await fetch(`${this.videoPath}/${videoID}/movie.json`)
            .then((res) => {
                if (!res.ok) {
                    throw new Error(`HTTP error! status: ${res.status}`);
                }
                return res.json();
            })
            .then((info: VideoInfo) => {
                frontendLogger.debug("VRM360 video info loaded.", {
                    fps: info.fps,
                    totalFrames: info.totalFrames,
                    totalDuration: info.totalDuration,
                });
                this.videoInfo = info;
            })
            .catch((e) => {
                frontendLogger.error("Failed to load VRM360 video info.", { error: e });
            });
    }

    // HLS動画を hidden video 要素として再生し、Three.js の VideoTexture 入力に使う。
    private createVideoElement(videoID: string): HTMLVideoElement {
        const video: HTMLVideoElement = document.createElement("video");
        video.crossOrigin = "anonymous";
        video.loop = true;
        // video.muted = true; // 音声をミュートする
        video.style.display = "none"; // 動画を画面に表示しない
        video.autoplay = true;
        video.setAttribute("playsinline", "");
        video.setAttribute("webkit-playsinline", "");
        void this.loadHls(video, `${this.videoPath}/${videoID}/index.m3u8`);
        return video;
    }

    // 背景球の色味がくすまないよう SRGB とフィルタ設定を明示する。
    // WebGPURenderer (WebGL 2 バックエンド含む) との互換性のため既定の RGBAFormat を維持する。
    private createVideoTexture(videoElement: HTMLVideoElement): VideoTexture {
        const texture: VideoTexture = new VideoTexture(videoElement);
        /* colorSpaceをSRGBにし、動画の色がくすむのを防ぐ */
        texture.colorSpace = SRGBColorSpace;
        texture.minFilter = LinearFilter;
        return texture;
    }

    private getCurrentTime(): number {
        return this.videoElement.currentTime;
    }

    getDuration(): number {
        return this.videoElement.duration;
    }

    private getCurrentFrameNo(): number {
        if (this.videoInfo) {
            return Math.floor(this.getCurrentTime() * this.videoInfo.fps);
        }
        return 0;
    }

    /**
     * 現在の動画フレームに対応する光源位置・照度を返す。
     * 同じ動画フレームの連続描画では `changed: false` として前回キャッシュを返し、
     * リフレッシュレート差による過剰平滑化と一時オブジェクト生成を防ぐ。
     */
    getLightingUpdate(): SphereVideoLightingUpdate {
        if (!this.videoInfo) {
            if (!this.initialDefaultEmitted) {
                this.initialDefaultEmitted = true;
                this.cachedLightPosition.set(0, 0, 0);
                this.cachedLightingUpdate.intensity = 1.0;
                this.cachedLightingUpdate.changed = true;
                return this.cachedLightingUpdate;
            }
            this.cachedLightingUpdate.changed = false;
            return this.cachedLightingUpdate;
        }
        const frameNo = this.getCurrentFrameNo();
        if (this.hasLoadedLighting && frameNo === this.cachedLightingFrameNo) {
            this.cachedLightingUpdate.changed = false;
            return this.cachedLightingUpdate;
        }
        this.cachedLightingFrameNo = frameNo;
        this.hasLoadedLighting = true;
        const frameInfo: FrameInfo | undefined = this.videoInfo.frameInfo[frameNo];
        if (!frameInfo) {
            frontendLogger.error("VRM360 frame info is missing.", { frameNo });
            this.cachedLightPosition.set(0, 0, 0);
            this.cachedLightingUpdate.intensity = 0;
        } else {
            this.sphericalToCartesianInto(
                frameInfo.lat,
                frameInfo.lon - 180,
                8,
                this.cachedLightPosition,
            );
            this.cachedLightingUpdate.intensity = frameInfo.brightness / 255;
        }
        this.cachedLightingUpdate.changed = true;
        return this.cachedLightingUpdate;
    }

    /* 動画から現在の光源位置を得る */
    // 360背景に合わせた簡易照明として使うため、座標はシーン向けに変換して返す。
    getLightPosition(): Vector3 {
        return this.getLightingUpdate().position;
    }

    /* 動画から現在の照度を得る(0.0～1.0)。デフォルトは1.0 */
    getLightIntensity(): number {
        return this.getLightingUpdate().intensity;
    }

    /* 緯度・経度・半径から、直交座標を既存 Vector3 へ書き込む。 */
    private sphericalToCartesianInto(
        lat: number,
        lon: number,
        radius: number,
        target: Vector3,
    ): Vector3 {
        const latRad = MathUtils.degToRad(lat);
        const lonRad = MathUtils.degToRad(lon);
        const x = radius * Math.cos(latRad) * Math.cos(lonRad);
        const y = radius * Math.sin(latRad);
        const z = radius * Math.cos(latRad) * Math.sin(lonRad);
        return target.set(x, y, z);
    }

    // hls.js は VRM360 動画再生時のみ必要なため、初期バンドル肥大化を避けるために遅延ロードする。
    // live/file 両対応だが、ライト推定の利用は file 動画のみ。
    private async loadHls(video: HTMLVideoElement, m3u8Path: string): Promise<void> {
        if (this.disposed) return;
        const retryPause: number = 5000;
        frontendLogger.info("Loading HLS stream.", { path: m3u8Path });
        const { default: Hls } = await import("hls.js");
        if (this.disposed) return;
        if (Hls.isSupported() && !this.isIOS()) {
            const hls = new Hls({
                maxLiveSyncPlaybackRate: 1.5,
            });
            this.hlsInstance = hls;

            hls.on(Hls.Events.ERROR, (_evt, data) => {
                if (this.disposed) return;
                frontendLogger.error("HLS error occurred.", {
                    type: data.type,
                    details: data.details,
                    fatal: data.fatal,
                });
                if (data.fatal) {
                    hls.destroy();
                    if (this.hlsInstance === hls) this.hlsInstance = undefined;

                    if (data.details === "manifestIncompatibleCodecsError") {
                        frontendLogger.error("HLS stream uses incompatible codecs.");
                    } else if (data.response && data.response.code === 404) {
                        frontendLogger.error("HLS stream not found; retrying.");
                    } else {
                        frontendLogger.error("HLS fatal error; retrying.", { error: data.error });
                    }

                    this.retryTimer = setTimeout(() => {
                        this.retryTimer = undefined;
                        if (!this.disposed) void this.loadHls(video, m3u8Path);
                    }, retryPause);
                }
            });

            hls.on(Hls.Events.MEDIA_ATTACHED, () => {
                frontendLogger.info("HLS media attached.");
                hls.loadSource(`${m3u8Path}${window.location.search}`);
            });

            hls.on(Hls.Events.MANIFEST_LOADED, () => {
                frontendLogger.info("HLS manifest loaded.");
                video.play();
            });

            video.onplay = () => {
                /* ライブ配信の場合、最新の映像が見れるようliveSyncPositionまでシークする */
                if (this.videoType === "live") {
                    const pos = hls.liveSyncPosition ?? undefined;
                    if (pos !== undefined) {
                        video.currentTime = pos;
                    }
                }
            };

            hls.attachMedia(video);
        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
            fetch(m3u8Path).then(() => {
                video.src = m3u8Path;
                video.play();
            });
        }
    }

    private isIOS(): boolean {
        return (
            /iPad|iPhone|iPod/.test(navigator.userAgent) ||
            (navigator.userAgent.includes("Mac") &&
                !!navigator.maxTouchPoints &&
                navigator.maxTouchPoints > 1)
        );
    }
}
