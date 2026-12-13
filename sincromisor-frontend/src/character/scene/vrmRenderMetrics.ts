import { Vector2 } from "three";
import type { LiveInputTiming } from "../runtime/sincroMotionClock";
import type { VrmQualityMode, VrmQualitySnapshot } from "./vrmAdaptiveQuality";
import {
    computePercentile,
    readRendererFrameStats,
    summarizeSamples,
    type VrmMeasurableRenderer,
    type VrmMetricSummary,
    type VrmRenderBackendKind,
} from "./vrmRenderMetricsStats";

export {
    computePercentile,
    readRendererFrameStats,
    summarizeSamples,
    type VrmMeasurableRenderer,
    type VrmMetricSummary,
    type VrmRenderBackendKind,
};

/**
 * 定常区間の描画性能スナップショット。初期化時間は区間リセットで除外する。
 *
 * - `inputToRenderDelayMs` は計測区間開始後に受領された最新ライブ入力から、CPU側の描画送出完了（`renderer.render()` 直後）までの経過ミリ秒を集計する。
 * - `drawCalls`・`triangles`・`drawingBufferWidth`・`drawingBufferHeight`・`internalPixels`・`pixelRatio` は最終フレームの値。
 */
export type VrmRenderMetricsSnapshot = {
    enabled: boolean;
    backend: VrmRenderBackendKind;
    frameCount: number;
    frameIntervalMs: VrmMetricSummary | undefined;
    sceneUpdateMs: VrmMetricSummary | undefined;
    characterUpdateMs: VrmMetricSummary | undefined;
    renderSubmitMs: VrmMetricSummary | undefined;
    inputToRenderDelayMs: VrmMetricSummary | undefined;
    drawCalls: number;
    triangles: number;
    drawingBufferWidth: number;
    drawingBufferHeight: number;
    internalPixels: number;
    pixelRatio: number;
    quality?: VrmQualitySnapshot;
};

/** 1フレームの描画計測入力。 */
export type VrmRenderFrameSample = {
    frameStartedAtMs: number;
    sceneUpdateMs: number;
    characterUpdateMs: number;
    renderSubmitMs: number;
    renderFinishedAtMs: number;
    backend: VrmRenderBackendKind;
    drawCalls: number;
    triangles: number;
    drawingBufferWidth: number;
    drawingBufferHeight: number;
    pixelRatio: number;
    liveInput?: LiveInputTiming;
};

/** 計測の開始・停止・区間リセット・集計取得および試験用の品質段階固定を行う制御口。 */
export type VrmRenderMetricsController = {
    start: () => void;
    stop: () => void;
    reset: () => void;
    getSnapshot: () => VrmRenderMetricsSnapshot;
    setQualityTier?: (mode: VrmQualityMode) => void;
};

/** 計測バッファの最大保持数。長時間有効化時のメモリ増加を抑える。 */
const MAX_METRIC_SAMPLES = 4096;

/**
 * VRM描画ループの性能計測を軽量に蓄積・集計する。
 * 未有効時は早期終了のみで通常描画への負荷を抑え、start()/reset() で定常区間を切り出す。
 */
export class VrmRenderMetricsCollector implements VrmRenderMetricsController {
    private enabled = false;
    private backend: VrmRenderBackendKind = "unknown";
    private frameCount = 0;
    private intervalStartedAtMs = 0;
    private lastFrameStartedAtMs?: number;
    private lastRecordedInputKey?: string;
    private drawCalls = 0;
    private triangles = 0;
    private drawingBufferWidth = 0;
    private drawingBufferHeight = 0;
    private pixelRatio = 1;
    private readonly frameIntervals: number[] = [];
    private readonly sceneUpdateDurations: number[] = [];
    private readonly characterUpdateDurations: number[] = [];
    private readonly renderSubmitDurations: number[] = [];
    private readonly inputToRenderDelays: number[] = [];
    /** 毎フレームの描画バッファ寸法取得で一時 Vector2 を割り当てないための再利用領域。 */
    private readonly bufferSizeTarget = new Vector2();
    private qualityReader?: () => VrmQualitySnapshot;
    private qualityModeSetter?: (mode: VrmQualityMode) => void;

    /** 品質制御の現在値読み取りと試験用固定口を接続する。 */
    attachQualityControl(hooks: {
        getSnapshot: () => VrmQualitySnapshot;
        setQualityMode: (mode: VrmQualityMode) => void;
    }): void {
        this.qualityReader = hooks.getSnapshot;
        this.qualityModeSetter = hooks.setQualityMode;
    }

    /** 試験・比較用途で品質段階を `"auto"` または指定段階へ固定する（OBS時は固定優先）。 */
    setQualityTier(mode: VrmQualityMode): void {
        this.qualityModeSetter?.(mode);
    }

    /** 描画バッファ寸法の読み取りに使う再利用 Vector2 を返す。 */
    getBufferSizeTarget(): Vector2 {
        return this.bufferSizeTarget;
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    /** 描画器の初期化完了時に判明したバックエンド種別を計測スナップショットへ反映する。 */
    setBackend(backend: VrmRenderBackendKind): void {
        this.backend = backend;
    }

    /** 計測を有効化し、それ以前の初期化・待機サンプルを消去して定常区間を開始する。 */
    start(): void {
        this.reset();
        this.enabled = true;
    }

    /** 計測を停止する。直前までの集計結果は getSnapshot() で取得できる。 */
    stop(): void {
        this.enabled = false;
    }

    /** 蓄積済みサンプルと前回フレーム時刻を初期化し、新しい計測区間を始める。 */
    reset(): void {
        this.frameCount = 0;
        this.intervalStartedAtMs = performance.now();
        this.lastFrameStartedAtMs = undefined;
        this.lastRecordedInputKey = undefined;
        this.frameIntervals.length = 0;
        this.sceneUpdateDurations.length = 0;
        this.characterUpdateDurations.length = 0;
        this.renderSubmitDurations.length = 0;
        this.inputToRenderDelays.length = 0;
    }

    /** 有効化中のみ1フレーム分の実測値を記録する。同一ライブ入力の再描画は重複計上しない。 */
    recordFrame(sample: VrmRenderFrameSample): void {
        if (!this.enabled) return;
        this.frameCount += 1;
        this.backend = sample.backend;
        this.drawCalls = sample.drawCalls;
        this.triangles = sample.triangles;
        this.drawingBufferWidth = sample.drawingBufferWidth;
        this.drawingBufferHeight = sample.drawingBufferHeight;
        this.pixelRatio = sample.pixelRatio;

        if (this.lastFrameStartedAtMs !== undefined) {
            pushBounded(
                this.frameIntervals,
                Math.max(0, sample.frameStartedAtMs - this.lastFrameStartedAtMs),
            );
        }
        this.lastFrameStartedAtMs = sample.frameStartedAtMs;

        pushBounded(this.sceneUpdateDurations, Math.max(0, sample.sceneUpdateMs));
        pushBounded(this.characterUpdateDurations, Math.max(0, sample.characterUpdateMs));
        pushBounded(this.renderSubmitDurations, Math.max(0, sample.renderSubmitMs));

        const input = sample.liveInput;
        if (
            input &&
            input.key !== this.lastRecordedInputKey &&
            Number.isFinite(input.receivedAtPerformanceMs) &&
            input.receivedAtPerformanceMs >= this.intervalStartedAtMs
        ) {
            this.lastRecordedInputKey = input.key;
            pushBounded(
                this.inputToRenderDelays,
                Math.max(0, sample.renderFinishedAtMs - input.receivedAtPerformanceMs),
            );
        }
    }

    /** 現在の蓄積サンプルから統計スナップショットを生成する。 */
    getSnapshot(): VrmRenderMetricsSnapshot {
        return {
            enabled: this.enabled,
            backend: this.backend,
            frameCount: this.frameCount,
            frameIntervalMs: summarizeSamples(this.frameIntervals),
            sceneUpdateMs: summarizeSamples(this.sceneUpdateDurations),
            characterUpdateMs: summarizeSamples(this.characterUpdateDurations),
            renderSubmitMs: summarizeSamples(this.renderSubmitDurations),
            inputToRenderDelayMs: summarizeSamples(this.inputToRenderDelays),
            drawCalls: this.drawCalls,
            triangles: this.triangles,
            drawingBufferWidth: this.drawingBufferWidth,
            drawingBufferHeight: this.drawingBufferHeight,
            internalPixels: this.drawingBufferWidth * this.drawingBufferHeight,
            pixelRatio: this.pixelRatio,
            ...(this.qualityReader ? { quality: this.qualityReader() } : {}),
        };
    }
}

/** 1フレームの3段階（環境更新→動作更新→描画送出）を実行しつつ、有効時だけ処理時間と統計を記録する。 */
export function runMeasuredRenderFrame(params: {
    collector: VrmRenderMetricsCollector | undefined;
    renderer: VrmMeasurableRenderer;
    bufferSizeTarget?: Vector2;
    frameStartMs?: number;
    updateScene: () => void;
    updateCharacter: () => void;
    render: () => void;
    readLiveInput: () => LiveInputTiming | undefined;
}): void {
    if (!params.collector?.isEnabled()) {
        params.updateScene();
        params.updateCharacter();
        params.render();
        return;
    }
    const frameStart = params.frameStartMs ?? performance.now();
    params.updateScene();
    const afterScene = performance.now();
    params.updateCharacter();
    const afterCharacter = performance.now();
    params.render();
    const afterRender = performance.now();
    const stats = readRendererFrameStats(
        params.renderer,
        params.bufferSizeTarget ?? params.collector.getBufferSizeTarget(),
    );
    params.collector.recordFrame({
        frameStartedAtMs: frameStart,
        sceneUpdateMs: afterScene - frameStart,
        characterUpdateMs: afterCharacter - afterScene,
        renderSubmitMs: afterRender - afterCharacter,
        renderFinishedAtMs: afterRender,
        ...stats,
        liveInput: params.readLiveInput(),
    });
}

function pushBounded(target: number[], value: number): void {
    if (!Number.isFinite(value)) return;
    if (target.length >= MAX_METRIC_SAMPLES) {
        target.shift();
    }
    target.push(value);
}
