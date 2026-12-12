import {
    LookingGlassConfig,
    type LookingGlassPolyfillOptions,
    LookingGlassWebXRPolyfill,
} from "@lookingglass/webxr";
import { getLookingGlassRuntimeConfig } from "./lookingGlassRuntimeConfig";
import { markLookingGlassXrSession } from "./lookingGlassXrBaseLayer";

export const DEFAULT_LOOKING_GLASS_TRACKBALL_PITCH_DEG = 25;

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

// polyfill は生成時オプションを保持するため、起動直前に runtime config を読み込んで初期化する。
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
        // LG セッション中の視点は Three.js カメラではなく polyfill 設定で決まるため、
        // preview と同じ「やや上から」の見え方に合わせる既定ピッチをここで与える。
        trackballX: 0,
        trackballY: (DEFAULT_LOOKING_GLASS_TRACKBALL_PITCH_DEG * Math.PI) / 180,
    };
    new LookingGlassWebXRPolyfill(options);
    polyfillActivatedInPage = true;
}

export function applyDefaultLookingGlassViewAngles(): void {
    // polyfill 再初期化の有無に関わらず、セッション開始時に既定の視点角を再適用する。
    // @lookingglass/webxr の内部状態はグローバルに残るため、停止/再開後に前回値が残る環境差を吸収する。
    LookingGlassConfig.trackballX = 0;
    LookingGlassConfig.trackballY = (DEFAULT_LOOKING_GLASS_TRACKBALL_PITCH_DEG * Math.PI) / 180;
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
