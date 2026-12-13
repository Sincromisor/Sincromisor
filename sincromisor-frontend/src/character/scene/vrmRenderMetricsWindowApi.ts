import type { VrmRenderMetricsController } from "./vrmRenderMetrics";

/**
 * 開発・試験用途でブラウザーから描画性能計測へアクセスするためのウィンドウAPI。
 * シーン実体や設定変更口を露出せず、計測の制御とスナップショット取得だけを委譲する。
 */
export type VrmRenderMetricsWindowApi = VrmRenderMetricsController;

declare global {
    interface Window {
        __SINCRO_VRM_RENDER_METRICS__?: VrmRenderMetricsWindowApi;
    }
}

/** 稼働中シーンの計測窓口を window に登録し、解除用の後始末関数を返す。 */
export function installVrmRenderMetricsWindowApi(api: VrmRenderMetricsWindowApi): () => void {
    const exposed: VrmRenderMetricsWindowApi = {
        start: () => api.start(),
        stop: () => api.stop(),
        reset: () => api.reset(),
        getSnapshot: () => api.getSnapshot(),
        ...(api.setQualityTier ? { setQualityTier: (mode) => api.setQualityTier?.(mode) } : {}),
    };
    if (typeof window !== "undefined") {
        window.__SINCRO_VRM_RENDER_METRICS__ = exposed;
    }
    return () => {
        if (typeof window !== "undefined" && window.__SINCRO_VRM_RENDER_METRICS__ === exposed) {
            delete window.__SINCRO_VRM_RENDER_METRICS__;
        }
    };
}
