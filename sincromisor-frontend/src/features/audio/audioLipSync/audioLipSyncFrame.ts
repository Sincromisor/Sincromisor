/** VRMの標準母音表情と解析音量（各0〜1）、発話状態を表す。 */
export type AudioLipSyncFrame = {
    aa: number;
    ih: number;
    ou: number;
    ee: number;
    oh: number;
    volume: number;
    speaking: boolean;
};

/** 音声リップシンクのノイズゲート判定に渡す追加オプション。 */
export type AudioLipSyncFrameOptions = {
    /**
     * 直前フレームの発話状態。
     * 指定時はヒステリシス判定を使い、未指定時は停止状態（false）からの開始判定を行う。
     */
    wasSpeaking?: boolean;
};

/**
 * 受信音声リップシンクのヒステリシス閾値（正規化音量 0〜1）。
 * 開始閾値を終了閾値より高く保つことで、語尾や微小雑音での発話フラグのちらつきを防ぐ。
 */
export const AUDIO_LIPSYNC_GATE = {
    startVolume: 0.06,
    endVolume: 0.03,
} as const;

/** 外部ライブラリの数値を有限の単位区間へ収める。 */
export function clampAudioWeight(value: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** 前回の発話状態に応じたヒステリシス閾値で、今回の発話状態を判定する。 */
export function resolveLipSyncSpeaking(volume: number, wasSpeaking = false): boolean {
    const threshold = wasSpeaking ? AUDIO_LIPSYNC_GATE.endVolume : AUDIO_LIPSYNC_GATE.startVolume;
    return volume >= threshold;
}

/** 正規化済み音量で母音を減衰させ、無音と閉口音素Sでは口を閉じる。 */
export function toAudioLipSyncFrame(
    weights: Readonly<Record<string, number>>,
    rawVolume: number,
    options?: AudioLipSyncFrameOptions,
): AudioLipSyncFrame {
    const volume = clampAudioWeight(rawVolume);
    const speaking = resolveLipSyncSpeaking(volume, options?.wasSpeaking);
    const aa = clampAudioWeight(weights.A ?? 0);
    const ih = clampAudioWeight(weights.I ?? 0);
    const ou = clampAudioWeight(weights.U ?? 0);
    const ee = clampAudioWeight(weights.E ?? 0);
    const oh = clampAudioWeight(weights.O ?? 0);
    const s = clampAudioWeight(weights.S ?? 0);
    const scale = speaking && s < Math.max(aa, ih, ou, ee, oh) ? volume * (1 - s) : 0;
    return {
        aa: aa * scale,
        ih: ih * scale,
        ou: ou * scale,
        ee: ee * scale,
        oh: oh * scale,
        volume,
        speaking,
    };
}
