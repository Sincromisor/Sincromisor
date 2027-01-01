import type { VRMExpressionManager, VRMExpressionPresetName } from "@pixiv/three-vrm";
import { MathUtils } from "three";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";
import { EYE_BEHAVIOR_CONFIG } from "./eyeBehaviorValues";
import {
    DEFAULT_BLINK_FRAME_INTERVAL_MS,
    evaluateBlinkWeight,
    resolveBlinkDurationMs,
    sampleBlinkIntervalMs,
    sampleDoubleBlinkGapMs,
} from "./eyeBlinkTiming";

/** `EyeBlinkController` の初期化オプション。テストでは `nowMs` と `random` を注入できる。 */
export type EyeBlinkControllerOptions = {
    nowMs?: number;
    random?: () => number;
};

const FRAME_INTERVAL_EMA_ALPHA = 0.35;
const STALE_RESUME_THRESHOLD_MS = 1000;
const SURPRISED_SUPPRESS_EXTENSION_MS = 450;

/**
 * VRM 標準 blink expression の状態機械。
 *
 * 指数分布の間隔サンプリング、低確率のダブルブリンク、非対称イージング開閉、
 * 大きな視線移動（サッカード）による誘発、および低 FPS 待機時の持続時間補正を担う。
 */
export class EyeBlinkController {
    private readonly expressionManager: VRMExpressionManager;
    private readonly availableBlinkPresets: Set<VRMExpressionPresetName>;
    private readonly random: () => number;
    private blinkStartedAtMs: number | undefined;
    private activeBlinkDurationMs: number = EYE_BEHAVIOR_CONFIG.blinkDurationMs;
    private isSecondOfDoubleBlink = false;
    private nextBlinkAtMs: number;
    private lastApplyAtMs: number | undefined;
    private lastBlinkCompletedAtMs: number | undefined;
    private suppressedUntilMs = -Infinity;
    private smoothedFrameIntervalMs = DEFAULT_BLINK_FRAME_INTERVAL_MS;
    private clockResetPending = false;

    constructor(
        expressionManager: VRMExpressionManager,
        availableBlinkPresets: Set<VRMExpressionPresetName>,
        options?: EyeBlinkControllerOptions,
    ) {
        this.expressionManager = expressionManager;
        this.availableBlinkPresets = new Set(availableBlinkPresets);
        this.random = options?.random ?? Math.random;
        const nowMs = options?.nowMs ?? performance.now();
        this.nextBlinkAtMs = nowMs + sampleBlinkIntervalMs("idle", this.random);
    }

    hasAvailablePresets(): boolean {
        return this.availableBlinkPresets.size > 0;
    }

    /** 非表示休止などからの再開時に、途中のまばたきとフレーム間隔の平滑値を初期化する。 */
    resetClock(): void {
        this.lastApplyAtMs = undefined;
        this.blinkStartedAtMs = undefined;
        this.isSecondOfDoubleBlink = false;
        this.smoothedFrameIntervalMs = DEFAULT_BLINK_FRAME_INTERVAL_MS;
        this.clockResetPending = true;
    }

    /**
     * 大きな視線移動（サッカード）を通知し、条件を満たせば確率的にまばたきを開始する。
     * 開始した場合は `true`、しきい値未満やクールダウン中などで見送った場合は `false` を返す。
     */
    notifySaccade(magnitude: number, nowMs: number): boolean {
        if (this.availableBlinkPresets.size === 0) {
            return false;
        }
        if (magnitude < EYE_BEHAVIOR_CONFIG.saccadeBlinkThreshold) {
            return false;
        }
        if (this.blinkStartedAtMs !== undefined || nowMs < this.suppressedUntilMs) {
            return false;
        }
        if (
            this.lastBlinkCompletedAtMs !== undefined &&
            nowMs - this.lastBlinkCompletedAtMs < EYE_BEHAVIOR_CONFIG.saccadeBlinkCooldownMs
        ) {
            return false;
        }
        if (this.random() >= EYE_BEHAVIOR_CONFIG.saccadeBlinkProbability) {
            return false;
        }
        this.startBlink(nowMs, false);
        return true;
    }

    apply(snapshot: CharacterBehaviorSnapshot, nowMs: number): void {
        if (this.availableBlinkPresets.size === 0) {
            return;
        }
        this.observeFrameInterval(nowMs);
        if (this.clockResetPending) {
            this.clockResetPending = false;
            if (nowMs - this.nextBlinkAtMs > STALE_RESUME_THRESHOLD_MS) {
                this.nextBlinkAtMs = nowMs + sampleBlinkIntervalMs(snapshot.state, this.random);
            }
        }
        if (this.isSuppressed(snapshot, nowMs)) {
            this.applyExpressions(0, 0);
            this.blinkStartedAtMs = undefined;
            this.isSecondOfDoubleBlink = false;
            this.suppressedUntilMs = Math.max(
                this.suppressedUntilMs,
                nowMs + SURPRISED_SUPPRESS_EXTENSION_MS,
            );
            this.nextBlinkAtMs = Math.max(this.nextBlinkAtMs, this.suppressedUntilMs);
            return;
        }
        if (this.blinkStartedAtMs === undefined && nowMs >= this.nextBlinkAtMs) {
            this.startBlink(nowMs, this.isSecondOfDoubleBlink);
        }
        if (this.blinkStartedAtMs === undefined) {
            this.applyExpressions(0, 0);
            return;
        }

        const elapsedMs = nowMs - this.blinkStartedAtMs;
        if (elapsedMs >= this.activeBlinkDurationMs) {
            this.finishBlink(snapshot, nowMs);
            return;
        }
        const value = evaluateBlinkWeight(elapsedMs / this.activeBlinkDurationMs);
        this.applyExpressions(value, value);
    }

    applyExpressions(left: number, right: number): void {
        const leftValue = Number.isFinite(left) ? MathUtils.clamp(left, 0, 1) : 0;
        const rightValue = Number.isFinite(right) ? MathUtils.clamp(right, 0, 1) : 0;
        const hasSeparateBlink =
            this.availableBlinkPresets.has("blinkLeft") ||
            this.availableBlinkPresets.has("blinkRight");

        // VRM 1.0 は `blink` を両目、`blinkLeft`/`blinkRight` を片目として定義する。
        // 片目 preset があるモデルでは左右を保持し、無いモデルだけ `blink` に畳み込む。
        if (hasSeparateBlink) {
            this.setExpressionIfAvailable("blink", 0);
            this.setExpressionIfAvailable("blinkLeft", leftValue);
            this.setExpressionIfAvailable("blinkRight", rightValue);
            return;
        }
        this.setExpressionIfAvailable("blink", Math.max(leftValue, rightValue));
    }

    private observeFrameInterval(nowMs: number): void {
        if (!Number.isFinite(nowMs)) {
            return;
        }
        if (this.lastApplyAtMs !== undefined) {
            const rawDeltaMs = nowMs - this.lastApplyAtMs;
            if (Number.isFinite(rawDeltaMs)) {
                const deltaMs = MathUtils.clamp(rawDeltaMs, 1, 100);
                this.smoothedFrameIntervalMs +=
                    (deltaMs - this.smoothedFrameIntervalMs) * FRAME_INTERVAL_EMA_ALPHA;
            }
        }
        this.lastApplyAtMs = nowMs;
    }

    private startBlink(nowMs: number, asDoubleFollowUp: boolean): void {
        this.blinkStartedAtMs = nowMs;
        this.isSecondOfDoubleBlink = asDoubleFollowUp;
        this.activeBlinkDurationMs = resolveBlinkDurationMs(this.smoothedFrameIntervalMs);
    }

    private finishBlink(snapshot: CharacterBehaviorSnapshot, nowMs: number): void {
        this.applyExpressions(0, 0);
        this.blinkStartedAtMs = undefined;
        this.lastBlinkCompletedAtMs = nowMs;
        if (
            !this.isSecondOfDoubleBlink &&
            this.random() < EYE_BEHAVIOR_CONFIG.doubleBlinkProbability
        ) {
            this.isSecondOfDoubleBlink = true;
            this.nextBlinkAtMs = nowMs + sampleDoubleBlinkGapMs(this.random);
            return;
        }
        this.isSecondOfDoubleBlink = false;
        this.nextBlinkAtMs = nowMs + sampleBlinkIntervalMs(snapshot.state, this.random);
    }

    private setExpressionIfAvailable(preset: VRMExpressionPresetName, value: number): void {
        if (!this.availableBlinkPresets.has(preset)) {
            return;
        }
        this.expressionManager.setValue(preset, MathUtils.clamp(value, 0, 1));
    }

    private isSuppressed(snapshot: CharacterBehaviorSnapshot, nowMs: number): boolean {
        return (
            snapshot.aiSpeech.expressionCode === 5 &&
            snapshot.aiSpeech.lastUpdatedAtMs !== undefined &&
            nowMs - snapshot.aiSpeech.lastUpdatedAtMs <=
                EYE_BEHAVIOR_CONFIG.surprisedBlinkSuppressMs
        );
    }
}
