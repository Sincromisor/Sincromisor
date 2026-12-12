import { WebGPURenderer } from "three/webgpu";
import { describe, expect, it } from "vitest";
import {
    installLookingGlassBaseLayerSelector,
    isLookingGlassXrSession,
    markLookingGlassXrSession,
} from "../lookingGlassXrBaseLayer";

function createDummySession(): XRSession {
    // reason: WeakSet のオブジェクト同一性判定だけを検証する最小セッションダミー。
    return {} as XRSession;
}

describe("lookingGlassXrBaseLayer", () => {
    it("Looking Glass 登録セッションだけ投影レイヤー・Binding・追加レイヤー判定を無効化し、通常XRと終了後は元の値を保つ", () => {
        const fakeXr = {
            _supportsLayers: true,
            _supportsGlBinding: true,
            _sessionUsesLayers: false,
            _session: null as XRSession | null,
        };
        installLookingGlassBaseLayerSelector(fakeXr);
        // 冪等に複数回呼んでも元の nativeSupportsLayers を維持する。
        installLookingGlassBaseLayerSelector(fakeXr);

        const lgSession = createDummySession();
        const standardSession = createDummySession();
        markLookingGlassXrSession(lgSession);

        expect(isLookingGlassXrSession(lgSession)).toBe(true);
        expect(isLookingGlassXrSession(standardSession)).toBe(false);

        // セッション未接続時は Three.js 本来の選択を維持する。
        expect(fakeXr._supportsLayers).toBe(true);
        expect(fakeXr._supportsGlBinding).toBe(true);

        // 標準 XR セッションでは投影レイヤー選択（true）と追加レイヤー状態を維持する。
        fakeXr._session = standardSession;
        fakeXr._sessionUsesLayers = true;
        expect(fakeXr._supportsLayers).toBe(true);
        expect(fakeXr._supportsGlBinding).toBe(true);
        expect(fakeXr._sessionUsesLayers).toBe(true);

        // Looking Glass セッション中だけ XRWebGLLayer 経路（false）へ分岐する。
        fakeXr._session = lgSession;
        expect(fakeXr._supportsLayers).toBe(false);
        expect(fakeXr._supportsGlBinding).toBe(false);
        expect(fakeXr._sessionUsesLayers).toBe(false);

        // セッション終了後は元の選択へ戻る。
        fakeXr._session = null;
        expect(fakeXr._supportsLayers).toBe(true);
        expect(fakeXr._supportsGlBinding).toBe(true);
        expect(fakeXr._sessionUsesLayers).toBe(true);
    });

    it("実際の Three.js WebGPURenderer.xr が想定する内部契約を持ち、主要メソッドの参照も一致する", () => {
        // reason: Node 環境の単体試験で DOM Canvas を使わずに WebGPURenderer.xr の内部契約だけを検証する最小スタブ。
        const fakeCanvas = {
            style: {},
            addEventListener() {},
            removeEventListener() {},
        } as unknown as HTMLCanvasElement;
        const renderer = new WebGPURenderer({ forceWebGL: true, canvas: fakeCanvas });
        expect(() => installLookingGlassBaseLayerSelector(renderer.xr)).not.toThrow();
        const descriptor = Object.getOwnPropertyDescriptor(renderer.xr, "_supportsLayers");
        expect(typeof descriptor?.get).toBe("function");
        expect(String(renderer.xr.setSession)).toContain("_supportsLayers");
        expect(String(renderer.xr.getBinding)).toContain("_supportsGlBinding");
        expect(String(renderer.xr.renderLayers)).toContain("_sessionUsesLayers");
    });

    it("Three.js の内部契約が変更された場合は例外で即検出する", () => {
        expect(() => installLookingGlassBaseLayerSelector({})).toThrow(
            "Three.js XRManager internal contract",
        );
    });
});
