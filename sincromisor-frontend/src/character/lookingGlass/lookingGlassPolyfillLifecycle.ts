import {
    LookingGlassConfig,
    type LookingGlassPolyfillOptions,
    LookingGlassWebXRPolyfill,
} from "@lookingglass/webxr";
import { getLookingGlassRuntimeConfig } from "./lookingGlassRuntimeConfig";
import { markLookingGlassXrSession } from "./lookingGlassXrBaseLayer";

// 水平に始めると頭と足の前後差が小さくなり、視点移動で足元だけが大きく動かない。
const initialAngles = { trackballX: 0, trackballY: 0 };

/** ページ内で一度でも Looking Glass ポリフィルが `navigator.xr` を差し替えたかを保持する。 */
let polyfillActivatedInPage = false;

/** 同一ページ寿命内で `navigator.xr` が Looking Glass ポリフィルへ置き換わっているかを返す。 */
export function isLookingGlassPolyfillActivated(): boolean {
    return polyfillActivatedInPage;
}

/** 単体試験向けにページ単位のポリフィル起動済みフラグを初期化する。 */
export function resetLookingGlassPolyfillActivatedForTests(): void {
    polyfillActivatedInPage = false;
}

/** 開始直前の設定を使ってポリフィルを初期化する。 */
export function initializeLookingGlassPolyfill(): void {
    const runtimeConfig = getLookingGlassRuntimeConfig();
    const options: LookingGlassPolyfillOptions = {
        tileHeight: runtimeConfig.tileHeight,
        numViews: runtimeConfig.numViews,
        targetX: 0,
        targetY: runtimeConfig.targetY,
        targetZ: runtimeConfig.targetZ,
        targetDiam: runtimeConfig.targetDiam,
        fovy: (runtimeConfig.fovyDeg * Math.PI) / 180,
        depthiness: runtimeConfig.depthiness,
        ...initialAngles,
    };
    new LookingGlassWebXRPolyfill(options);
    polyfillActivatedInPage = true;
}

/** ポリフィルを再利用する場合も、前回ドラッグした視点角をリセットする。 */
export function applyDefaultLookingGlassViewAngles(): void {
    Object.assign(LookingGlassConfig, initialAngles);
}

/**
 * `@lookingglass/webxr` ポリフィル初回起動時のセッション事前問い合わせを行う。
 * `isSessionSupported` が失敗しても最終判定は `requestSession` 側へ委ねる。
 */
export async function warmupLookingGlassPolyfillSession(): Promise<boolean> {
    if (!navigator.xr) return false;
    try {
        await navigator.xr.isSessionSupported("immersive-vr");
        return true;
    } catch {
        return false;
    }
}

/** Looking Glass ポリフィル経由で immersive-vr セッションを取得し、XRWebGLLayer 分岐対象として登録する。 */
export async function requestLookingGlassXrSession(): Promise<XRSession> {
    const xrSession = await navigator.xr?.requestSession("immersive-vr", {
        optionalFeatures: ["local-floor"],
    });
    if (!xrSession) throw new Error("WebXR API is not available in this browser.");
    // WebGPURenderer (forceWebGL: true) でこのセッションだけ XRWebGLLayer 経路を選ばせる。
    markLookingGlassXrSession(xrSession);
    return xrSession;
}
