import { HemisphereLight, Scene } from "three";
import { afterEach, expect, it, vi } from "vitest";
import { VrmContactShadow } from "../vrmContactShadow";
import { VRMLight } from "../vrmLight";
import { VRMScene } from "../vrmScene";
import { resolveWindowEnvironment } from "../windowEnvironment";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it("通常・XR・単発描画の順序と予約、時刻の取得位置を維持する", () => {
    const calls: string[] = [];
    let nowMs = 100;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    const requestAnimationFrame = vi.fn();
    vi.stubGlobal("window", { requestAnimationFrame });
    let frame: ((time: number) => void) | undefined;
    const setAnimationLoop = vi.fn((callback: (time: number) => void) => {
        frame = callback;
    });
    const characterUpdate = vi.fn((timestamp = performance.now()) => {
        calls.push(`character:${timestamp}`);
    });
    // WebGL資源を作らず、公開入口から本番のフレーム処理と予約処理を実行する。
    const scene: VRMScene = Object.create(VRMScene.prototype);
    Object.assign(scene, {
        xrMode: false,
        scene: {},
        vrmCamera: { camera: {} },
        vrmCharacterManager: { update: characterUpdate },
        updateScene: () => {
            calls.push("environment");
            nowMs += 1;
        },
        renderer: {
            xr: { isPresenting: false },
            render: () => calls.push("render"),
            setAnimationLoop,
        },
    });
    scene.start();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(calls.splice(0)).toEqual(["environment", "character:101", "render"]);
    expect(setAnimationLoop).toHaveBeenCalledOnce();
    frame?.(999);
    expect(calls.splice(0)).toEqual(["environment", "character:102", "render"]);
    Object.assign(scene, { xrMode: true });
    scene.start();
    expect(calls).toEqual([]);
    expect(setAnimationLoop).toHaveBeenCalledTimes(2);
    expect(frame).toBeDefined();
    frame?.(999);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(calls.splice(0)).toEqual(["environment", "character:103", "render"]);
    scene.renderOnce(42);
    expect(calls.splice(0)).toEqual(["environment", "character:42", "render"]);
    scene.renderOnce();
    expect(calls).toEqual(["environment", "character:104", "render"]);
    expect(characterUpdate).toHaveBeenCalledTimes(5);
});

it.each([true, false])("室内表示の有無（%s）に応じて人物と透過の両方に床影が従う", (indoor) => {
    const scene: VRMScene = Object.create(VRMScene.prototype);
    const shadow = indoor ? new VrmContactShadow() : undefined;
    Object.assign(scene, {
        contactShadow: shadow,
        vrmLight: new VRMLight(),
        vrmCharacterManager: { setVisible: vi.fn() },
    });
    const visible = () => Boolean(shadow?.visible && shadow.material.visible);
    scene.setCharacterVisible(true);
    scene.setConversationScene("room");
    expect(visible()).toBe(indoor);
    scene.setCharacterVisible(false);
    expect(visible()).toBe(false);
    scene.setConversationScene("obs");
    scene.setCharacterVisible(true);
    expect(visible()).toBe(false);
    scene.setConversationScene("room");
    expect(visible()).toBe(indoor);
});

it("半球光を含む室内照明を往復し、選択中の光だけを使う", () => {
    const runtime: VRMScene = Object.create(VRMScene.prototype);
    const scene = new Scene();
    const light = new VRMLight();
    Object.assign(runtime, { scene, vrmLight: light, contactShadow: new VrmContactShadow() });
    for (const [id, ambient, hemi] of [
        ["room", 1.1, 0],
        ["room-hemisphere", 0.15, 0.5],
        ["room-low", 0.65, 0],
        ["room", 1.1, 0],
    ] as const) {
        runtime.setConversationScene(id);
        expect(light.light.intensity).toBe(1.7);
        expect(light.ambientLight.intensity).toBe(ambient);
        expect(
            scene.children
                .filter((child) => child instanceof HemisphereLight)
                .map((light) => light.intensity),
        ).toEqual(hemi ? [hemi] : []);
    }
});

it("同じ窓辺で時刻と天候を変えると、表示中の人物の照明が更新される", () => {
    const runtime: VRMScene = Object.create(VRMScene.prototype);
    const scene = new Scene();
    const light = new VRMLight();
    Object.assign(runtime, { scene, vrmLight: light, contactShadow: new VrmContactShadow() });
    const noon = new Date(2026, 6, 1, 12);
    const settings = { windowMonth: "live", windowHour: "live", windowWeather: "sunny" } as const;
    runtime.setConversationScene("window", resolveWindowEnvironment(settings, noon));
    const sunnyIntensity = light.light.intensity;
    runtime.setConversationScene(
        "window",
        resolveWindowEnvironment({ ...settings, windowWeather: "rain" }, noon),
    );
    expect(light.light.intensity).toBeLessThan(sunnyIntensity);
    const rainyIntensity = light.light.intensity;
    runtime.setConversationScene(
        "window",
        resolveWindowEnvironment({ ...settings, windowHour: 0, windowWeather: "rain" }, noon),
    );
    expect(light.light.intensity).toBeLessThan(rainyIntensity);
    runtime.setConversationScene("room");
    expect(light.light.intensity).toBe(1.7);
});
