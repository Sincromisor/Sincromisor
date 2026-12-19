/** 負荷に応じて段階適用する描画品質レベル（高画質 → 低負荷の順 + 省 GPU 固定）。 */
export type VrmQualityTier =
    | "full"
    | "resolution-high"
    | "resolution-low"
    | "reduced-outlines"
    | "reduced-shadows"
    | "low-gpu";

/** 品質制御の動作モード。通常は `"auto"`、省 GPU 選択時は `"low-gpu"`、比較・試験時のみ特定段階へ固定できる。 */
export type VrmQualityMode = "auto" | VrmQualityTier;

/** 利用者が設定 UI から選択できる VRM 描画品質プリセット。 */
export const VRM_RENDER_QUALITY_PRESETS = ["auto", "low-gpu"] as const;

/** 利用者設定の VRM 描画品質プリセット型。既定は `"auto"`。 */
export type VrmRenderQualityPreset = (typeof VRM_RENDER_QUALITY_PRESETS)[number];

/** 各品質段階の具体的な描画設定。見た目の影響が小さい順に解像度→衣服輪郭→落ち影を調整する。 */
export type VrmQualityTierProfile = {
    tier: VrmQualityTier;
    resolutionScale: number;
    omitSecondaryOutlines: boolean;
    allowUpperBodyShadows: boolean;
    /** 継続描画ループのフレームレート上限（未指定時は無制限）。OBS 固定・XR 提示中は適用しない。 */
    maxFps?: number;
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
    maxFps?: number;
};

/**
 * サーバー同居環境向けの省 GPU 描画プロファイル。
 * 30 fps 上限・0.7 倍解像度・衣服輪郭省略・落ち影無効を一括で適用する。
 * 自動品質低下の配列には含めず、利用者が明示選択した場合のみ有効化する。
 */
export const VRM_LOW_GPU_PROFILE: VrmQualityTierProfile = {
    tier: "low-gpu",
    resolutionScale: 0.7,
    omitSecondaryOutlines: true,
    allowUpperBodyShadows: false,
    maxFps: 30,
} as const;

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
    if (tier === "low-gpu") return VRM_LOW_GPU_PROFILE;
    return VRM_QUALITY_TIER_PROFILES.find((p) => p.tier === tier) ?? VRM_QUALITY_TIER_PROFILES[0];
}

/** 外部入力や保存値から許容される VRM 描画品質プリセットだけを復元し、不正値は `"auto"` へ戻す。 */
export function normalizeVrmRenderQualityPreset(value: unknown): VrmRenderQualityPreset {
    if (value === "auto" || value === "low-gpu") return value;
    return "auto";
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
