/** デコード済み音声。チャンネルごとに正規化された浮動小数点サンプルを持つ。 */
export type DecodedVoice = {
    sampleRate: number;
    channels: Float32Array[];
};

const SAMPLE_RATE = 16000;
const MAX_SECONDS = 10;
// フルスケールの0.1%未満のRMSは実質無音として拒否する。
const MIN_RMS = 0.001;

/** 先頭10秒以内をモノラル16kHz s16le PCMの標準Base64へ変換する。 */
export function convertDecodedVoice({ sampleRate, channels }: DecodedVoice): string {
    const length = Math.min(...channels.map((channel) => channel.length), sampleRate * MAX_SECONDS);
    if (
        !Number.isFinite(sampleRate) ||
        sampleRate <= 0 ||
        channels.length === 0 ||
        length < sampleRate
    ) {
        throw new Error("Voice sample must be at least one second.");
    }
    const count = Math.floor((length * SAMPLE_RATE) / sampleRate);
    const pcm = new Uint8Array(count * 2);
    const view = new DataView(pcm.buffer);
    let squares = 0;
    for (let index = 0; index < count; index++) {
        // 出力サンプルの時間区間を平均し、ダウンサンプリング時の高域を抑える。
        const start = (index * sampleRate) / SAMPLE_RATE;
        const end = ((index + 1) * sampleRate) / SAMPLE_RATE;
        let sum = 0;
        for (let source = Math.floor(start); source < Math.ceil(end); source++) {
            const weight = Math.min(end, source + 1) - Math.max(start, source);
            for (const channel of channels) sum += (channel[source] ?? 0) * weight;
        }
        const sample = Math.max(-1, Math.min(1, sum / (end - start) / channels.length));
        squares += sample * sample;
        view.setInt16(index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
    if (!Number.isFinite(squares) || Math.sqrt(squares / count) < MIN_RMS) {
        throw new Error("Voice sample is silent.");
    }
    let binary = "";
    for (const byte of pcm) binary += String.fromCharCode(byte);
    return btoa(binary);
}

/** PCM WAVを直接読み取る。その他のコンテナや符号化はWeb Audioに委ねる。 */
export function readPcmWav(buffer: ArrayBuffer): DecodedVoice | undefined {
    const view = new DataView(buffer);
    if (!hasWavHeader(view)) return undefined;
    let format: { channels: number; rate: number } | undefined;
    let data: { offset: number; size: number } | undefined;
    for (let offset = 12; offset + 8 <= view.byteLength; ) {
        const id = view.getUint32(offset);
        const size = view.getUint32(offset + 4, true);
        const body = offset + 8;
        if (body + size > view.byteLength) return undefined;
        if (id === 0x666d7420 && size >= 16) {
            if (view.getUint16(body, true) !== 1 || view.getUint16(body + 14, true) !== 16)
                return undefined;
            format = {
                channels: view.getUint16(body + 2, true),
                rate: view.getUint32(body + 4, true),
            };
        } else if (id === 0x64617461) {
            data = { offset: body, size };
        }
        offset = body + size + (size % 2);
    }
    if (!format || !data || !format.channels || !format.rate) return undefined;
    return decodePcmFrames(view, format, data);
}

// RIFFの先頭とWAVE識別子を確認する。短い入力も範囲外アクセスせず拒否する。
function hasWavHeader(view: DataView): boolean {
    return (
        view.byteLength >= 12 &&
        view.getUint32(0) === 0x52494646 &&
        view.getUint32(8) === 0x57415645
    );
}

// PCM WAVの正負の最大値をそれぞれ浮動小数点の±1に対応させる。
function decodePcmFrames(
    view: DataView,
    format: { channels: number; rate: number },
    data: { offset: number; size: number },
): DecodedVoice {
    const frames = Math.min(
        Math.floor(data.size / (format.channels * 2)),
        format.rate * MAX_SECONDS,
    );
    const channels = Array.from({ length: format.channels }, (_, channel) => {
        const samples = new Float32Array(frames);
        for (let frame = 0; frame < frames; frame++) {
            const sample = view.getInt16(
                data.offset + (frame * format.channels + channel) * 2,
                true,
            );
            samples[frame] = sample / (sample < 0 ? 32768 : 32767);
        }
        return samples;
    });
    return { sampleRate: format.rate, channels };
}

/** ブラウザーが対応する音声ファイルを変換する。デコード失敗時は固定文言を返す。 */
export async function convertVoiceSample(file: Blob): Promise<string> {
    let decoded: DecodedVoice;
    try {
        const buffer = await file.arrayBuffer();
        const wav = readPcmWav(buffer);
        if (wav) {
            decoded = wav;
        } else {
            const context = new AudioContext();
            try {
                const audio = await context.decodeAudioData(buffer);
                decoded = {
                    sampleRate: audio.sampleRate,
                    channels: Array.from({ length: audio.numberOfChannels }, (_, index) =>
                        audio.getChannelData(index),
                    ),
                };
            } finally {
                await context.close();
            }
        }
    } catch {
        // ブラウザー由来の例外にファイル情報が含まれ得る。
        throw new Error("Voice sample could not be decoded.");
    }
    return convertDecodedVoice(decoded);
}

/** 同梱プリセットを取得して生PCMへ変換する。 */
export async function loadPresetVoiceSample(preset: "female" | "male"): Promise<string> {
    const response = await fetch(`${import.meta.env.BASE_URL}media/translate-voices/${preset}.wav`);
    if (!response.ok) throw new Error("Voice preset could not be loaded.");
    return convertVoiceSample(await response.blob());
}
