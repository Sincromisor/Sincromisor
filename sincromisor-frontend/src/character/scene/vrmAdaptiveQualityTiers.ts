/** 負荷に応じて段階適用する描画品質レベル（高画質 → 低負荷の順）。 */
export type VrmQualityTier =
    | "full"
    | "resolution-high"
    | "resolution-low"
    | "reduced-outlines"
    | "reduced-shadows";

/** 品質制御の動作モード。通常は `"auto"`、比較・試験時のみ特定段階へ固定できる。 */
export type VrmQualityMode = "auto" | VrmQualityTier;

/** 各品質段階の具体的な描画設定。見た目の影響が小さい順に解像度→衣服輪郭→落ち影を調整する。 */
export type VrmQualityTierProfile = {
    tier: VrmQualityTier;
    resolutionScale: number;
    omitSecondaryOutlines: boolean;
    allowUpperBodyShadows: boolean;
};

/** 現在シーン・モデルで各段階の効果が実際に発生するかを示す能力情報。 */
export type VrmQualityCapabilities = {
    hasReducibleOutlines: boolean;
    sceneUsesUpperBodyShadows: boolean;
};

/** 計測スナップショットや試験から参照できる現在の品質制御状態。 */
export type VrmQualitySnapshot = {
    mode: VrmQualityMode;
    effectiveTier: VrmQualityTier;
    obsLocked: boolean;
    resolutionScale: number;
    omitSecondaryOutlines: boolean;
    omittedOutlineCount: number;
    allowUpperBodyShadows: boolean;
};

/** 品質段階の順序定義。自動低下は配列前方→後方、自動復帰は後方→前方へ遷移する。 */
export const VRM_QUALITY_TIER_PROFILES: readonly VrmQualityTierProfile[] = [
    {
        tier: "full",
        resolutionScale: 1.0,
        omitSecondaryOutlines: false,
        allowUpperBodyShadows: true,
    },
    {
        tier: "resolution-high",
        resolutionScale: 0.85,
        omitSecondaryOutlines: false,
        allowUpperBodyShadows: true,
    },
    {
        tier: "resolution-low",
        resolutionScale: 0.7,
        omitSecondaryOutlines: false,
        allowUpperBodyShadows: true,
    },
    {
        tier: "reduced-outlines",
        resolutionScale: 0.7,
        omitSecondaryOutlines: true,
        allowUpperBodyShadows: true,
    },
    {
        tier: "reduced-shadows",
        resolutionScale: 0.7,
        omitSecondaryOutlines: true,
        allowUpperBodyShadows: false,
    },
] as const;

/** 段階名から対応する品質プロファイルを引く。 */
export function getQualityTierProfile(tier: VrmQualityTier): VrmQualityTierProfile {
    return VRM_QUALITY_TIER_PROFILES.find((p) => p.tier === tier) ?? VRM_QUALITY_TIER_PROFILES[0];
}

/** 現在のシーン・モデル能力のもとで、実効描画結果が変わる次の品質段階インデックスを探す。 */
export function findNextEffectiveTierIndex(
    currentIndex: number,
    direction: 1 | -1,
    capabilities: VrmQualityCapabilities,
): number | undefined {
    const currentSig = effectiveSignature(VRM_QUALITY_TIER_PROFILES[currentIndex], capabilities);
    let candidate = currentIndex + direction;
    while (candidate >= 0 && candidate < VRM_QUALITY_TIER_PROFILES.length) {
        if (effectiveSignature(VRM_QUALITY_TIER_PROFILES[candidate], capabilities) !== currentSig) {
            return candidate;
        }
        candidate += direction;
    }
    return undefined;
}

function effectiveSignature(
    profile: VrmQualityTierProfile,
    capabilities: VrmQualityCapabilities,
): string {
    const outlines = profile.omitSecondaryOutlines && capabilities.hasReducibleOutlines;
    const shadows = profile.allowUpperBodyShadows && capabilities.sceneUsesUpperBodyShadows;
    return `${profile.resolutionScale}|${outlines}|${shadows}`;
}
