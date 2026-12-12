import { Vector2 } from "three";

/** 描画に使用している実行時バックエンド種別。 */
export type VrmRenderBackendKind = "webgpu" | "webgl2" | "webgl1" | "unknown";

/** 単一計測項目のパーセンタイル集計結果（単位: ミリ秒）。 */
export type VrmMetricSummary = {
    sampleCount: number;
    median: number;
    p95: number;
    p99: number;
    mean: number;
    min: number;
    max: number;
};

/** WebGLRenderer / WebGPURenderer の双方から統計を読み取る最小インターフェース。 */
export type VrmMeasurableRenderer = {
    info?: {
        render?: {
            calls?: number;
            drawCalls?: number;
            triangles?: number;
        };
    };
    getPixelRatio?: () => number;
    getDrawingBufferSize?: (target: Vector2) => Vector2;
    domElement?: { width?: number; height?: number };
    getContext?: () => unknown;
    backend?: unknown;
};

/**
 * 昇順ソート済み配列からパーセンタイル値（線形補間）を算出する。
 *
 * @param sorted 有限値のみを含む昇順配列。
 * @param percentile 0〜100 の範囲のパーセンタイル位置。
 */
export function computePercentile(sorted: readonly number[], percentile: number): number {
    if (sorted.length === 0) return 0;
    if (sorted.length === 1) return sorted[0];
    const clamped = Math.min(100, Math.max(0, percentile));
    const position = (clamped / 100) * (sorted.length - 1);
    const lowerIndex = Math.floor(position);
    const upperIndex = Math.ceil(position);
    if (lowerIndex === upperIndex) return sorted[lowerIndex];
    const weight = position - lowerIndex;
    return sorted[lowerIndex] + (sorted[upperIndex] - sorted[lowerIndex]) * weight;
}

/** 数値サンプル列を中央値・95・99パーセンタイル等へ集計する。サンプル空時は undefined。 */
export function summarizeSamples(samples: readonly number[]): VrmMetricSummary | undefined {
    if (samples.length === 0) return undefined;
    const sorted = [...samples].sort((a, b) => a - b);
    let sum = 0;
    for (const value of sorted) sum += value;
    return {
        sampleCount: sorted.length,
        median: computePercentile(sorted, 50),
        p95: computePercentile(sorted, 95),
        p99: computePercentile(sorted, 99),
        mean: sum / sorted.length,
        min: sorted[0],
        max: sorted[sorted.length - 1],
    };
}

/** 描画器の統計・内部画素数・実バックエンド種別を読み取る。 */
export function readRendererFrameStats(
    renderer: VrmMeasurableRenderer,
    bufferSizeTarget: Vector2 = new Vector2(),
): {
    backend: VrmRenderBackendKind;
    drawCalls: number;
    triangles: number;
    drawingBufferWidth: number;
    drawingBufferHeight: number;
    pixelRatio: number;
} {
    const backend = detectRendererBackend(renderer);
    const renderInfo = renderer.info?.render;
    // WebGPURenderer では drawCalls が1フレーム値（calls は累計）のため、drawCalls を優先する。
    const drawCalls =
        typeof renderInfo?.drawCalls === "number" ? renderInfo.drawCalls : (renderInfo?.calls ?? 0);
    const triangles = renderInfo?.triangles ?? 0;
    const pixelRatio = renderer.getPixelRatio?.() ?? 1;
    let drawingBufferWidth = 0;
    let drawingBufferHeight = 0;
    if (renderer.getDrawingBufferSize) {
        const size = renderer.getDrawingBufferSize(bufferSizeTarget);
        drawingBufferWidth = Math.max(0, Math.round(size.x));
        drawingBufferHeight = Math.max(0, Math.round(size.y));
    } else if (renderer.domElement) {
        drawingBufferWidth = Math.max(0, Math.round(renderer.domElement.width ?? 0));
        drawingBufferHeight = Math.max(0, Math.round(renderer.domElement.height ?? 0));
    }
    return {
        backend,
        drawCalls,
        triangles,
        drawingBufferWidth,
        drawingBufferHeight,
        pixelRatio,
    };
}

function detectRendererBackend(renderer: VrmMeasurableRenderer): VrmRenderBackendKind {
    const backend = renderer.backend;
    if (backend && typeof backend === "object") {
        if ("isWebGPUBackend" in backend && backend.isWebGPUBackend === true) return "webgpu";
        if ("isWebGLBackend" in backend && backend.isWebGLBackend === true) return "webgl2";
    }
    const context = renderer.getContext?.();
    if (
        typeof WebGL2RenderingContext !== "undefined" &&
        context instanceof WebGL2RenderingContext
    ) {
        return "webgl2";
    }
    if (typeof WebGLRenderingContext !== "undefined" && context instanceof WebGLRenderingContext) {
        return "webgl1";
    }
    // テスト環境等で WebGL2RenderingContext が未定義でも、標準コンテキストオブジェクトなら webgl2 扱いとする。
    if (context && typeof context === "object" && "drawElementsInstanced" in context) {
        return "webgl2";
    }
    return "unknown";
}
