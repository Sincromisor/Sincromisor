/**
 * Looking Glass ポリフィル初期化後の `#VRButton` クリックを `LookingGlassXRController` へ集約する橋渡し。
 *
 * ポリフィル初期化前は標準の `VRButton` 動作を妨げず、初期化後（`navigator.xr` がポリフィルへ
 * 置き換わった後）だけキャプチャ段階でクリックを横取りし、未識別のセッション生成と多重開始を防ぐ。
 */

/** Looking Glass XR 制御が描画器へ要求する最小インタフェース（WebGPURenderer 互換）。 */
export type LookingGlassXrRenderer = {
    domElement: HTMLCanvasElement;
    xr: {
        enabled: boolean;
        isPresenting?: boolean;
        getBaseLayer?: () => XRWebGLLayer | XRProjectionLayer | null;
        getSession?: () => XRSession | null;
        setSession?: (session: XRSession) => Promise<void>;
    };
};

/** 開始要求からセッション終了まで、同じ描画器で並行して別のセッションを作らないための進行状態。 */
export type LookingGlassSessionAttempt = {
    starting: boolean;
    stopRequested: boolean;
    ended: boolean;
    closing: boolean;
    session?: XRSession;
    sessionEnd?: Promise<void>;
    button?: HTMLButtonElement;
};

/** 開始試行の初期状態を生成する。 */
export function createLookingGlassSessionAttempt(
    button?: HTMLButtonElement,
): LookingGlassSessionAttempt {
    return { starting: true, stopRequested: false, ended: false, closing: false, button };
}

/** 同じ描画器で標準 WebXR セッションが進行中かを判定する。 */
export function isStandardXrSessionActive(renderer: LookingGlassXrRenderer): boolean {
    if (renderer.xr.getSession?.() != null) {
        return true;
    }
    return renderer.xr.isPresenting === true;
}

/**
 * ポリフィル初期化後の `#VRButton` クリックを Looking Glass 制御の開始・停止へ集約する。
 * 初期化前は介入せず、破棄時にドキュメントのキャプチャリスナーを解除する。
 */
export function bindLookingGlassVrButtonIntercept(params: {
    shouldIntercept: () => boolean;
    onToggle: () => void;
}): () => void {
    if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
        return () => {};
    }
    const handleClickCapture = (event: Event): void => {
        if (!params.shouldIntercept()) return;
        const target = event.target;
        const isVrButton =
            target !== null &&
            typeof target === "object" &&
            (("id" in target && target.id === "VRButton") ||
                ("closest" in target &&
                    typeof target.closest === "function" &&
                    target.closest("#VRButton") !== null));
        if (!isVrButton) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        params.onToggle();
    };
    document.addEventListener("click", handleClickCapture, { capture: true });
    return () => {
        document.removeEventListener("click", handleClickCapture, { capture: true });
    };
}
