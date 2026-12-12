/**
 * Three.js r187 の `WebGPURenderer`（`forceWebGL: true`）で、Looking Glass のセッションだけ
 * `XRWebGLLayer` を選択させるためのセッション単位レイヤー分岐。
 *
 * 理由:
 * Chrome が標準で `XRWebGLBinding.prototype.createProjectionLayer` を公開しているため、
 * Three.js r187 の `XRManager` は `_supportsLayers = true` と判定し、Looking Glass ポリフィルが
 * 生成したセッションを標準 `XRWebGLBinding` へ渡して型エラーになる（Three.js #31432 と同種）。
 * ブラウザー全体の `XRWebGLBinding` を削除・改変すると通常の WebXR へ波及するため、
 * 対象描画器の `xr` インスタンス上で、Looking Glass として登録された `XRSession` のみ
 * `_supportsLayers` を `false` と評価させる。
 *
 * 撤去条件:
 * Three.js がセッション単位で `XRWebGLLayer` / `XRProjectionLayer` を選ぶ公式 API を提供し、
 * あるいは `@lookingglass/webxr` が標準 `XRWebGLBinding` / WebGPU XR に対応した段階で撤去する。
 */

const lookingGlassSessions = new WeakSet<XRSession>();
const installedManagers = new WeakSet<object>();

/** Looking Glass ポリフィルから取得したセッションを `XRWebGLLayer` 選択対象として登録する。 */
export function markLookingGlassXrSession(session: XRSession): void {
    lookingGlassSessions.add(session);
}

/** 指定セッションが Looking Glass 用の `XRWebGLLayer` 選択対象かを返す。 */
export function isLookingGlassXrSession(session: XRSession | null | undefined): boolean {
    return session != null && lookingGlassSessions.has(session);
}

type ThreeXrManagerInternal = {
    _supportsLayers: boolean;
    _supportsGlBinding: boolean;
    _sessionUsesLayers: boolean;
    _session: XRSession | null;
};

function isSupportedThreeXrManager(value: unknown): value is ThreeXrManagerInternal {
    if (!value || typeof value !== "object") return false;
    return (
        "_supportsLayers" in value &&
        typeof value._supportsLayers === "boolean" &&
        "_supportsGlBinding" in value &&
        typeof value._supportsGlBinding === "boolean" &&
        "_sessionUsesLayers" in value &&
        typeof value._sessionUsesLayers === "boolean" &&
        "_session" in value
    );
}

/**
 * 対象 `XRManager` インスタンスへセッション単位のレイヤー分岐を取り付ける（冪等）。
 *
 * Three.js の更新で内部フィールド（`_supportsLayers` / `_supportsGlBinding` / `_sessionUsesLayers` /
 * `_session`）の構成が変わった場合は、静かに失敗させず例外を送出して互換性破綻を即座に検出する。
 */
export function installLookingGlassBaseLayerSelector(xrManager: unknown): void {
    if (!xrManager || typeof xrManager !== "object") {
        throw new Error(
            "Expected a Three.js XRManager instance for Looking Glass layer selection.",
        );
    }
    if (installedManagers.has(xrManager)) return;
    if (!isSupportedThreeXrManager(xrManager)) {
        throw new Error(
            "Three.js XRManager internal contract (_supportsLayers / _supportsGlBinding / _sessionUsesLayers / _session) changed; update Looking Glass base-layer workaround.",
        );
    }
    const nativeSupportsLayers = xrManager._supportsLayers;
    const nativeSupportsGlBinding = xrManager._supportsGlBinding;
    let storedSessionUsesLayers = xrManager._sessionUsesLayers;
    Object.defineProperty(xrManager, "_supportsLayers", {
        configurable: true,
        enumerable: true,
        get(this: ThreeXrManagerInternal) {
            if (this._session && lookingGlassSessions.has(this._session)) {
                return false;
            }
            return nativeSupportsLayers;
        },
    });
    Object.defineProperty(xrManager, "_supportsGlBinding", {
        configurable: true,
        enumerable: true,
        get(this: ThreeXrManagerInternal) {
            if (this._session && lookingGlassSessions.has(this._session)) {
                return false;
            }
            return nativeSupportsGlBinding;
        },
    });
    Object.defineProperty(xrManager, "_sessionUsesLayers", {
        configurable: true,
        enumerable: true,
        get(this: ThreeXrManagerInternal) {
            if (this._session && lookingGlassSessions.has(this._session)) {
                return false;
            }
            return storedSessionUsesLayers;
        },
        set(value: boolean) {
            storedSessionUsesLayers = Boolean(value);
        },
    });
    installedManagers.add(xrManager);
}
