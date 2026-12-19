/**
 * VRM 継続描画ループの最大フレームレートを制限する純粋な間隔判定器。
 *
 * 次回描画予定時刻（`nextRenderAtMs`）を固定周期 `1000 / maxFps` で進めることで、
 * 60 Hz 環境の微小ジッター（1.5 ms）による 20 fps 落ちを防ぎつつ、
 * 62 Hz 等のわずかに高いリフレッシュ環境でも長期的な平均描画頻度が `maxFps` を超えないようにする。
 */

/** 60 Hz 画面（約 16.67 ms 周期）のジッターで 2 フレーム目を取りこぼさないための許容幅（ms）。 */
const FRAME_INTERVAL_JITTER_TOLERANCE_MS = 1.5;

export class VrmFrameRateLimiter {
    private nextRenderAtMs?: number;
    private activeMaxFps?: number;

    /**
     * 現在時刻 `nowMs` でフレームを描画すべきかを判定する。
     *
     * `maxFps` が未指定または 0 以下のときは無制限として常に `true` を返す。
     * 制限値が変化した場合や時刻が逆転した場合は基準予定時刻を初期化する。
     */
    shouldRender(nowMs: number, maxFps: number | undefined): boolean {
        if (maxFps === undefined || !Number.isFinite(maxFps) || maxFps <= 0) {
            this.reset();
            return true;
        }
        if (!Number.isFinite(nowMs)) {
            return true;
        }
        const minIntervalMs = 1000 / maxFps;
        if (this.nextRenderAtMs === undefined || this.activeMaxFps !== maxFps) {
            this.activeMaxFps = maxFps;
            this.nextRenderAtMs = nowMs + minIntervalMs;
            return true;
        }
        // 時刻逆転や非単調な値では停滞を避けるため基準をリセットして描画する。
        if (nowMs < this.nextRenderAtMs - minIntervalMs * 2) {
            this.nextRenderAtMs = nowMs + minIntervalMs;
            return true;
        }
        if (nowMs + FRAME_INTERVAL_JITTER_TOLERANCE_MS < this.nextRenderAtMs) {
            return false;
        }
        // 予定時刻を固定周期で進めて誤差を次回へ持ち越し、長期平均が maxFps を超えないようにする。
        // 1周期以上遅れた復帰時のみ現在時刻基準へ再同期し、連続バースト描画を防ぐ。
        const steppedNext = this.nextRenderAtMs + minIntervalMs;
        this.nextRenderAtMs = steppedNext <= nowMs ? nowMs + minIntervalMs : steppedNext;
        return true;
    }

    /** 品質切替・非表示再開・XR終了・復旧時に予定時刻を破棄する。 */
    reset(): void {
        this.nextRenderAtMs = undefined;
        this.activeMaxFps = undefined;
    }
}
