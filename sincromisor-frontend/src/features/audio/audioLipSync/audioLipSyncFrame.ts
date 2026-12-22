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

/** 外部ライブラリの数値を有限の単位区間へ収める。 */
export function clampAudioWeight(value: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** 正規化済み音量で母音を減衰させ、無音と閉口音素Sでは口を閉じる。 */
export function toAudioLipSyncFrame(
    weights: Readonly<Record<string, number>>,
    rawVolume: number,
): AudioLipSyncFrame {
    const volume = clampAudioWeight(rawVolume);
    const speaking = volume >= 0.05;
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
