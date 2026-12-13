import {
    findNextEffectiveTierIndex,
    getQualityTierProfile,
    VRM_QUALITY_TIER_PROFILES,
    type VrmQualityCapabilities,
    type VrmQualityMode,
    type VrmQualitySnapshot,
    type VrmQualityTier,
    type VrmQualityTierProfile,
} from "./vrmAdaptiveQualityTiers";
import { isObsStudioBrowser } from "./vrmRendererBackend";

export {
    getQualityTierProfile,
    VRM_QUALITY_TIER_PROFILES,
    type VrmQualityCapabilities,
    type VrmQualityMode,
    type VrmQualitySnapshot,
    type VrmQualityTier,
    type VrmQualityTierProfile,
};

/**
 * ヒステリシス判定の既定パラメータ。
 *
 * - 60 fps 描画を基準に、平均フレーム間隔が 25 ms 以上（40 fps 未満）を 2 秒継続したら一段低下する。
 * - 18 ms 以下（約 55.6 fps 以上）が 8 秒継続したら一段復帰し、境界付近の頻繁な切り替えを抑える。
 * - 復帰直後（10 秒以内）に再び低下へ戻った場合は、同段階への再復帰を 30 秒保留して振動を防ぐ。
 * - 初期化・復帰・段階変更直後は 1 秒かつ 10 フレームのウォームアップで過渡スパイクを無視する。
 */
export const DEFAULT_ADAPTIVE_QUALITY_CONFIG = {
    evaluationWindowMs: 1000,
    downgradeThresholdMs: 25,
    downgradeHoldMs: 2000,
    upgradeThresholdMs: 18,
    upgradeHoldMs: 8000,
    warmupMs: 1000,
    warmupFrames: 10,
    upgradeBounceWindowMs: 10000,
    upgradeRetryCooldownMs: 30000,
    /** タブ復帰やデバッガ停止による極端な外れ値（1 秒超の単発間隔）は判定から除外する。 */
    maxSampleIntervalMs: 1000,
} as const;

/** 品質制御の判定パラメータ。単体試験では時間窓を差し替えて決定的に検証できる。 */
export type VrmAdaptiveQualityConfig = {
    evaluationWindowMs: number;
    downgradeThresholdMs: number;
    downgradeHoldMs: number;
    upgradeThresholdMs: number;
    upgradeHoldMs: number;
    warmupMs: number;
    warmupFrames: number;
    upgradeBounceWindowMs: number;
    upgradeRetryCooldownMs: number;
    maxSampleIntervalMs: number;
};

/**
 * フレーム間隔から負荷を判定し、ヒステリシス付きで描画品質段階を決定する純粋な状態機械。
 *
 * - OBS ブラウザーソースまたは OBS 透過シーン時は自動・手動を問わず常に `full` に固定する。
 * - 自動遷移では、落ち影が無効なシーンや省略候補のないモデルで結果が同一になる段階を飛ばす。
 * - 毎フレームは数値加算のみで配列割り当てを行わず、計測未有効時のオーバーヘッドを抑える。
 */
export class VrmAdaptiveQualityPolicy {
    private readonly config: VrmAdaptiveQualityConfig;
    private mode: VrmQualityMode = "auto";
    private autoTierIndex = 0;
    private readonly obsBrowserLocked: boolean;
    private obsSceneLocked = false;
    private readonly autoEnabled: boolean;
    private lastFrameTimestampMs?: number;
    private warmupStartedAtMs?: number;
    private warmupFrameCount = 0;
    private windowElapsedMs = 0;
    private windowIntervalSumMs = 0;
    private windowSampleCount = 0;
    private downgradeHoldMs = 0;
    private upgradeHoldMs = 0;
    private lastUpgrade?: { toIndex: number; atMs: number };
    private readonly blockedUpgradeUntilMs = new Map<number, number>();

    constructor(options?: {
        isObsBrowser?: boolean;
        autoEnabled?: boolean;
        config?: Partial<VrmAdaptiveQualityConfig>;
    }) {
        this.obsBrowserLocked = options?.isObsBrowser ?? isObsStudioBrowser();
        this.autoEnabled = options?.autoEnabled ?? true;
        this.config = { ...DEFAULT_ADAPTIVE_QUALITY_CONFIG, ...options?.config };
    }

    /** OBS ブラウザーソースまたは OBS 透過シーンにより品質が `full` 固定かを返す。 */
    isObsLocked(): boolean {
        return this.obsBrowserLocked || this.obsSceneLocked;
    }

    /** 現在自動品質制御のフレーム間隔判定が有効かを返す（OBS固定・手動固定時は false）。 */
    isAutoEvaluating(): boolean {
        return !this.isObsLocked() && this.autoEnabled && this.mode === "auto";
    }

    /** 現在の設定と OBS 固定を考慮した実効品質プロファイルを返す。 */
    getEffectiveProfile(): VrmQualityTierProfile {
        if (this.isObsLocked()) return VRM_QUALITY_TIER_PROFILES[0];
        if (this.mode !== "auto") return getQualityTierProfile(this.mode);
        return VRM_QUALITY_TIER_PROFILES[this.autoTierIndex];
    }

    /** 現在の動作モード（`"auto"` または固定段階）を返す。 */
    getMode(): VrmQualityMode {
        return this.mode;
    }

    /** OBS 透過シーンの選択状態を同期し、変更があれば判定履歴をリセットする。 */
    setObsSceneLocked(locked: boolean): boolean {
        if (this.obsSceneLocked === locked) return false;
        const previous = this.getEffectiveProfile().tier;
        this.obsSceneLocked = locked;
        this.resetEvaluation();
        return previous !== this.getEffectiveProfile().tier;
    }

    /** 品質モードを切り替える。OBS 固定時は実効段階を `full` のまま維持する。 */
    setMode(mode: VrmQualityMode): boolean {
        const previous = this.getEffectiveProfile().tier;
        this.mode = mode;
        this.resetEvaluation();
        return previous !== this.getEffectiveProfile().tier;
    }

    /**
     * 非表示休止・XR終了・モデル/シーン交換・復旧・タブ復帰時に過渡スパイクを捨てる。
     * 再復帰の振動を抑えるため、復帰直後の再低下で設定した再復帰保留（`blockedUpgradeUntilMs`）は維持する。
     */
    resetEvaluation(): void {
        this.lastFrameTimestampMs = undefined;
        this.warmupStartedAtMs = undefined;
        this.warmupFrameCount = 0;
        this.windowElapsedMs = 0;
        this.windowIntervalSumMs = 0;
        this.windowSampleCount = 0;
        this.downgradeHoldMs = 0;
        this.upgradeHoldMs = 0;
    }

    /**
     * 継続描画ループのフレーム時刻を受け取り、必要なら品質段階を 1 段階だけ遷移させる。
     * 実効品質段階が変化した場合のみ `true` を返す。
     */
    recordFrame(timestampMs: number, capabilities: VrmQualityCapabilities): boolean {
        if (!Number.isFinite(timestampMs)) return false;
        if (this.isObsLocked() || !this.autoEnabled || this.mode !== "auto") return false;
        if (this.lastFrameTimestampMs === undefined) {
            this.lastFrameTimestampMs = timestampMs;
            this.warmupStartedAtMs = timestampMs;
            this.warmupFrameCount = 0;
            return false;
        }
        const dt = timestampMs - this.lastFrameTimestampMs;
        this.lastFrameTimestampMs = timestampMs;
        // 時刻逆転や 1 秒超の極端な停止（タブ非表示復帰など）は判定に使わずウォームアップへ戻す。
        if (dt <= 0 || dt > this.config.maxSampleIntervalMs) {
            this.resetEvaluation();
            this.lastFrameTimestampMs = timestampMs;
            this.warmupStartedAtMs = timestampMs;
            return false;
        }
        this.warmupFrameCount += 1;
        const warmupElapsed = timestampMs - (this.warmupStartedAtMs ?? timestampMs);
        if (
            this.warmupFrameCount < this.config.warmupFrames ||
            warmupElapsed < this.config.warmupMs
        ) {
            return false;
        }
        this.windowElapsedMs += dt;
        this.windowIntervalSumMs += dt;
        this.windowSampleCount += 1;
        if (this.windowElapsedMs < this.config.evaluationWindowMs) return false;

        const avgIntervalMs = this.windowIntervalSumMs / this.windowSampleCount;
        const elapsed = this.windowElapsedMs;
        this.windowElapsedMs = 0;
        this.windowIntervalSumMs = 0;
        this.windowSampleCount = 0;
        return this.evaluateWindow(avgIntervalMs, elapsed, timestampMs, capabilities);
    }

    private evaluateWindow(
        avgIntervalMs: number,
        elapsedMs: number,
        nowMs: number,
        capabilities: VrmQualityCapabilities,
    ): boolean {
        if (avgIntervalMs >= this.config.downgradeThresholdMs) {
            this.upgradeHoldMs = 0;
            this.downgradeHoldMs += elapsedMs;
            if (this.downgradeHoldMs >= this.config.downgradeHoldMs) {
                return this.stepTier(1, nowMs, capabilities);
            }
            return false;
        }
        if (avgIntervalMs <= this.config.upgradeThresholdMs) {
            this.downgradeHoldMs = 0;
            this.upgradeHoldMs += elapsedMs;
            if (this.upgradeHoldMs >= this.config.upgradeHoldMs) {
                return this.stepTier(-1, nowMs, capabilities);
            }
            return false;
        }
        // 中間域（18 ms〜25 ms）では双方の継続カウンタをリセットし、境界での揺れを防ぐ。
        this.downgradeHoldMs = 0;
        this.upgradeHoldMs = 0;
        return false;
    }

    private stepTier(
        direction: 1 | -1,
        nowMs: number,
        capabilities: VrmQualityCapabilities,
    ): boolean {
        const currentIndex = this.autoTierIndex;
        const candidate = findNextEffectiveTierIndex(currentIndex, direction, capabilities);
        if (candidate === undefined) {
            this.downgradeHoldMs = 0;
            this.upgradeHoldMs = 0;
            return false;
        }
        if (direction === -1) {
            if (nowMs < (this.blockedUpgradeUntilMs.get(candidate) ?? 0)) return false;
            this.lastUpgrade = { toIndex: candidate, atMs: nowMs };
        } else if (
            this.lastUpgrade?.toIndex === currentIndex &&
            nowMs - this.lastUpgrade.atMs <= this.config.upgradeBounceWindowMs
        ) {
            // 復帰直後に再び低下へ戻った場合は、同段階への再復帰を一定時間保留する。
            this.blockedUpgradeUntilMs.set(
                currentIndex,
                nowMs + this.config.upgradeRetryCooldownMs,
            );
        }
        this.autoTierIndex = candidate;
        this.resetEvaluation();
        return true;
    }
}
