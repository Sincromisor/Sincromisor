/**
 * video fixture URL から captureStream 用の HTMLVideoElement / MediaStream を作る境界。
 * fixture load failure は caller に throw し、camera permission や tracker lifecycle とは分ける。
 */
export async function createFixtureVideoStream(
    url: string,
    signal: AbortSignal,
): Promise<{
    stream: MediaStream;
    video: HTMLVideoElement;
}> {
    signal.throwIfAborted();
    const video = document.createElement("video");
    video.src = url;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    // 動画読込中にも停止を受け付け、play の待ちと loadeddata の待ちを終了させる。
    const abort = () => releaseFixtureVideo(video);
    signal.addEventListener("abort", abort, { once: true });
    try {
        await video.play();
        signal.throwIfAborted();
        await waitForVideoFrame(video, signal);
        signal.throwIfAborted();
        return { video, stream: captureVideoStream(video) };
    } catch (error) {
        if (!signal.aborted) releaseFixtureVideo(video);
        throw error;
    } finally {
        signal.removeEventListener("abort", abort);
    }
}

/** 固定動画の再生と読込を停止する。 */
export function releaseFixtureVideo(video: HTMLVideoElement): void {
    video.pause();
    video.removeAttribute("src");
    video.load();
}

function captureVideoStream(sourceVideo: HTMLVideoElement): MediaStream {
    if ("captureStream" in sourceVideo && typeof sourceVideo.captureStream === "function") {
        return sourceVideo.captureStream();
    }
    if ("mozCaptureStream" in sourceVideo && typeof sourceVideo.mozCaptureStream === "function") {
        return sourceVideo.mozCaptureStream();
    }
    throw new Error("HTMLVideoElement.captureStream() is not supported.");
}

function waitForVideoFrame(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const listeners = new AbortController();
        const cleanup = () => listeners.abort();
        const options = { once: true, signal: listeners.signal };
        video.addEventListener(
            "loadeddata",
            () => {
                cleanup();
                resolve();
            },
            options,
        );
        video.addEventListener(
            "error",
            () => {
                cleanup();
                reject(new Error("Could not load fixture video."));
            },
            options,
        );
        signal.addEventListener(
            "abort",
            () => {
                cleanup();
                reject(signal.reason);
            },
            options,
        );
    });
}
