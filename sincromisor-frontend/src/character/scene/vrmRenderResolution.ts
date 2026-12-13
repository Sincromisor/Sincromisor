import { isObsStudioBrowser } from "./vrmRendererBackend";

/**
 * 通常画面の 3D 描画で適用する `devicePixelRatio` の上限。
 * DPR 2〜3 の高画素密度端末では 3D 内部画素数が 4〜9 倍へ膨張する一方、
 * 顔・髪・眼鏡の輪郭鮮明さは 1.5 付近で実用上十分保たれるため上限を設ける。
 * DOM 側の UI 描画解像度には影響しない。
 */
export const DEFAULT_MAX_RENDER_PIXEL_RATIO = 1.5;

/**
 * 品質制御などから指定できる内部解像度スケールの最小・最大値。
 * 下限 0.5 は 3D 描画の輪郭・表情の視認性が極端に崩れない安全域として定める。
 */
export const MIN_RENDER_RESOLUTION_SCALE = 0.5;
export const MAX_RENDER_RESOLUTION_SCALE = 1.0;

/** 内部解像度スケールを安全な範囲 `[0.5, 1.0]` へ丸める。非有限値は 1.0 へ戻す。 */
export function clampRenderResolutionScale(scale: number): number {
    if (!Number.isFinite(scale)) return MAX_RENDER_RESOLUTION_SCALE;
    return Math.min(MAX_RENDER_RESOLUTION_SCALE, Math.max(MIN_RENDER_RESOLUTION_SCALE, scale));
}

/**
 * 3D キャンバスへ適用する実効ピクセル比を算出する。
 *
 * - OBS ブラウザーソース（`window.obsstudio` あり）では配信品質の意図しない縮小や変動を避けるため、
 *   上限 1.5 や内部解像度スケールを適用せず、初期化・リサイズ時点の端末 `devicePixelRatio` をそのまま維持する。
 * - 通常画面では端末の `devicePixelRatio` を `maxPixelRatio`（既定 1.5）で抑え、さらに `resolutionScale` を掛ける。
 *   極端な縮小ズームとの掛け合わせで描画バッファが潰れないよう、最終的な実効ピクセル比も下限 0.5（`MIN_RENDER_RESOLUTION_SCALE`）で保護する。
 * - 算出値の適用は `VRMScene` が所有し、初期化・リサイズ・スケール変更・XR 終了（`sessionend` / Looking Glass 復帰）・
 *   デバイス喪失復旧のタイミングで反映する。XR 提示中は Three.js の XR 管理へ委ねる。
 */
export function resolveEffectiveRenderPixelRatio(params: {
    devicePixelRatio?: number;
    maxPixelRatio?: number;
    resolutionScale?: number;
    isObs?: boolean;
}): number {
    const rawDpr =
        params.devicePixelRatio ??
        (typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
            ? window.devicePixelRatio
            : 1);
    const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
    const isObs = params.isObs ?? isObsStudioBrowser();
    if (isObs) {
        return safeDpr;
    }
    const maxDpr =
        params.maxPixelRatio !== undefined &&
        Number.isFinite(params.maxPixelRatio) &&
        params.maxPixelRatio > 0
            ? params.maxPixelRatio
            : DEFAULT_MAX_RENDER_PIXEL_RATIO;
    const scale = clampRenderResolutionScale(params.resolutionScale ?? MAX_RENDER_RESOLUTION_SCALE);
    return Math.max(MIN_RENDER_RESOLUTION_SCALE, Math.min(safeDpr, maxDpr) * scale);
}

/** 品質調停器とフォールバックスケールから `VRMScene` の実効ピクセル比を算出する。OBS固定時は端末DPRを維持する。 */
export function resolveSceneEffectivePixelRatio(
    quality: { getEffectiveResolutionScale: () => number; isObsLocked: () => boolean } | undefined,
    fallbackScale: number,
): number {
    return resolveEffectiveRenderPixelRatio({
        resolutionScale: quality?.getEffectiveResolutionScale() ?? fallbackScale,
        isObs: quality?.isObsLocked() ? true : undefined,
    });
}

/** 品質調停器・手動指定・描画器実DPRをまとめて評価し、必要なら確定スケールを適用してリサイズする。 */
export function applySceneResolutionScale(
    quality:
        | {
              setManualResolutionScale: (scale: number) => void;
              getEffectiveResolutionScale: () => number;
              isObsLocked: () => boolean;
          }
        | undefined,
    currentScale: number,
    requestedScale: number,
    manual: boolean,
    currentRendererPixelRatio: number | undefined,
    onApply: (effectiveScale: number) => void,
): void {
    if (manual) quality?.setManualResolutionScale(requestedScale);
    const update = resolveScenePixelRatioUpdate({
        currentScale,
        requestedScale: quality?.getEffectiveResolutionScale() ?? requestedScale,
        obsLocked: quality?.isObsLocked() ?? false,
        currentRendererPixelRatio,
    });
    if (update.shouldResize) onApply(update.effectiveScale);
}

/**
 * `VRMScene` の現在スケール・品質制御・OBS 固定状態から実効ピクセル比と更新要否を判定する。
 * OBS 透過シーンへの切替や復帰でスケールが 1.0 のまま実効 DPR だけが変わる場合もリサイズ対象とする。
 */
export function resolveScenePixelRatioUpdate(params: {
    currentScale: number;
    requestedScale: number;
    obsLocked: boolean;
    currentRendererPixelRatio?: number;
}): { effectiveScale: number; nextPixelRatio: number; shouldResize: boolean } {
    const clamped = clampRenderResolutionScale(params.requestedScale);
    const effectiveScale = params.obsLocked ? MAX_RENDER_RESOLUTION_SCALE : clamped;
    const nextPixelRatio = resolveEffectiveRenderPixelRatio({
        resolutionScale: effectiveScale,
        isObs: params.obsLocked ? true : undefined,
    });
    const ratioChanged =
        params.currentRendererPixelRatio !== undefined &&
        params.currentRendererPixelRatio !== nextPixelRatio;
    return {
        effectiveScale,
        nextPixelRatio,
        shouldResize: params.currentScale !== effectiveScale || ratioChanged,
    };
}
