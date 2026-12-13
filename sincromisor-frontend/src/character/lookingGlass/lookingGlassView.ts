import type { PerspectiveCamera, Vector3 } from "three";
import type { VRMCamera } from "../scene/vrmCamera";
import { isLookingGlassXrSession } from "./lookingGlassXrBaseLayer";

/**
 * ポリフィルの左下原点をThree.js r187の上端基準に変換する。
 * WebGLBackendが描画時にYを反転するため、補正しないとキルトの行だけが逆順になる。
 * セッション固有のレイヤーに限り、毎回その時点の描画バッファの高さを使う。
 */
export function bindLookingGlassViewport(
    session: XRSession,
    layer: XRWebGLLayer | XRProjectionLayer | null | undefined,
): void {
    if (!isLookingGlassXrSession(session)) return;
    if (!layer || !("getViewport" in layer)) {
        throw new Error("Looking Glass requires an XRWebGLLayer with viewports.");
    }
    const original = layer.getViewport;
    layer.getViewport = (view) => {
        const viewport = original.call(layer, view);
        if (!viewport) return viewport;
        const { x, y, width, height } = viewport;
        return { x, y: layer.framebufferHeight - height - y, width, height };
    };
    session.addEventListener(
        "end",
        () => {
            layer.getViewport = original;
        },
        { once: true },
    );
}

type MultiviewRenderer = {
    isPresenting?: boolean;
    getSession?: () => XRSession | null;
    getCamera?: () => { cameras: readonly { position: Vector3 }[] };
};

/**
 * キャラクターの更新前に、そのフレームの描画カメラと首の目標を選ぶ。
 * Three.jsは左端の視点を描画カメラへコピーするため、プレビュー用カメラを分け、
 * 顔追跡がないときは左右対称に並ぶ視点の両端から中央を求める。
 */
export function selectVrmFrameCamera(
    xr: MultiviewRenderer,
    view: Pick<VRMCamera, "camera" | "lookingGlassCamera" | "headTargetPosition">,
): PerspectiveCamera {
    view.headTargetPosition = undefined;
    if (!xr.isPresenting || !isLookingGlassXrSession(xr.getSession?.())) return view.camera;
    const views = xr.getCamera?.().cameras;
    const first = views?.[0];
    const last = views?.[views.length - 1];
    if (first && last) view.headTargetPosition = first.position.clone().lerp(last.position, 0.5);
    return view.lookingGlassCamera;
}
