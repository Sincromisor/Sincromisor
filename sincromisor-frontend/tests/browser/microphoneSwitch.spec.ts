import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.SINCRO_SETTINGS_TEST_BASE_URL ?? "http://127.0.0.1:5173" });

test("失効したマイクを取得して次の取得に失敗しても、現用入力の音が加工後に届く", async ({
    page,
}) => {
    await page.route("**/mic-fixture", (route) =>
        route.fulfill({ contentType: "text/html", body: "<button>開始</button>" }),
    );
    await page.goto("/mic-fixture");
    await page.getByRole("button").click();
    const result = await page.evaluate(async (path) => {
        const { UserMediaManager } = await import(path);
        const manager = new UserMediaManager();
        manager.disableVideo();
        const context = new AudioContext();
        const source = context.createOscillator();
        const input = context.createMediaStreamDestination();
        source.connect(input);
        const b = input.stream.clone();
        const streams = [input.stream, b];
        navigator.mediaDevices.getUserMedia = async () => {
            const stream = streams.shift();
            if (!stream) throw new DOMException("missing", "NotFoundError");
            return stream;
        };
        const output = await new Promise<MediaStreamTrack>((resolve, reject) =>
            manager.getUserMedia(resolve, () => {}, reject),
        );
        const unexpected = () => {
            throw new Error("Unexpected replacement");
        };
        await manager.reacquireAudioTrack(() => false, unexpected);
        const error = await manager
            .reacquireAudioTrack(() => true, unexpected)
            .catch((error: DOMException) => error.name);
        // 切替失敗後に発振を開始し、古い音声バッファを成功と誤認しない。
        const analyser = context.createAnalyser();
        context.createMediaStreamSource(new MediaStream([output])).connect(analyser);
        source.start();
        const samples = new Float32Array(analyser.fftSize);
        for (let frame = 0; frame < 120; frame++) {
            await new Promise(requestAnimationFrame);
            analyser.getFloatTimeDomainData(samples);
            if (samples.some((value) => value !== 0)) break;
        }
        const result = {
            error,
            processed: output !== input.stream.getAudioTracks()[0],
            audible: samples.some((value) => value !== 0),
            discarded: b.getAudioTracks()[0].readyState,
        };
        manager.close();
        await context.close();
        return result;
    }, "/features/media/userMedia/userMediaManager.ts");
    expect(result).toEqual({
        error: "NotFoundError",
        processed: true,
        audible: true,
        discarded: "ended",
    });
});
