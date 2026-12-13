import type { VRM } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import { Box3, Group, type Material, Mesh, Scene, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VrmAdaptiveQualityPolicy, type VrmQualityCapabilities } from "../vrmAdaptiveQuality";
import { VrmIndoorSceneEffects } from "../vrmIndoorSceneEffects";
import { VRMLight } from "../vrmLight";
import { isReducibleOutlineMaterial, VrmOutlineQualityController } from "../vrmOutlineQuality";
import { VrmRenderMetricsCollector } from "../vrmRenderMetrics";
import { installVrmRenderMetricsWindowApi } from "../vrmRenderMetricsWindowApi";
import { resolveScenePixelRatioUpdate } from "../vrmRenderResolution";
import { executeVrmSceneFrame } from "../vrmSceneFrameExecution";
import { VrmSceneQualityCoordinator } from "../vrmSceneQualityCoordinator";
import { VrmUpperBodyShadows } from "../vrmUpperBodyShadows";
import { resolveWindowEnvironment } from "../windowEnvironment";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const FULL_CAPS: VrmQualityCapabilities = {
    hasReducibleOutlines: true,
    sceneUsesUpperBodyShadows: true,
};

function feedFrames(
    policy: VrmAdaptiveQualityPolicy,
    startMs: number,
    count: number,
    intervalMs: number,
    caps: VrmQualityCapabilities = FULL_CAPS,
): { nowMs: number; changes: number } {
    let nowMs = startMs;
    let changes = 0;
    for (let i = 0; i < count; i += 1) {
        nowMs += intervalMs;
        if (policy.recordFrame(nowMs, caps)) changes += 1;
    }
    return { nowMs, changes };
}

function makeOutlineMaterial(name: string, visible = true): MToonNodeMaterial {
    const material = new MToonNodeMaterial({ name });
    material.isOutline = true;
    material.visible = visible;
    return material;
}

function makeSurfaceMaterial(name: string): MToonNodeMaterial {
    const material = new MToonNodeMaterial({ name });
    material.isOutline = false;
    return material;
}

function makeFakeVrm(materials: Material[]): VRM {
    const scene = new Group();
    for (const material of materials) {
        scene.add(new Mesh(undefined, material));
    }
    // reason: 輪郭材質の分類・復元と影適用だけを検証する最小VRMスタブ。
    return {
        scene,
        materials,
        humanoid: { getNormalizedBoneNode: () => undefined },
    } as unknown as VRM;
}

describe("VrmAdaptiveQualityPolicy", () => {
    it("低下と復帰に異なる閾値・継続時間・中間不感帯・ウォームアップ・再復帰保留を適用する", () => {
        const policy = new VrmAdaptiveQualityPolicy({ isObsBrowser: false, autoEnabled: true });
        expect(policy.getEffectiveProfile().tier).toBe("full");

        // ウォームアップ（1秒かつ10フレーム）中は高負荷でも切り替えない。
        let t = 0;
        policy.recordFrame(t, FULL_CAPS);
        let res = feedFrames(policy, t, 30, 35); // 1050ms -> ウォームアップ完了直後
        t = res.nowMs;
        expect(policy.getEffectiveProfile().tier).toBe("full");

        // 25 ms 以上（35 ms）を 2 秒継続すると 1 段階だけ resolution-high へ低下する。
        res = feedFrames(policy, t, 60, 35); // 2100ms
        t = res.nowMs;
        expect(res.changes).toBe(1);
        expect(policy.getEffectiveProfile().tier).toBe("resolution-high");

        // 中間域（21 ms）では低下も復帰も進まない。
        res = feedFrames(policy, t, 200, 21); // 4200ms
        t = res.nowMs;
        expect(policy.getEffectiveProfile().tier).toBe("resolution-high");

        // 18 ms 以下（16 ms）を 4 秒継続しても、8 秒に満たないため復帰しない。
        res = feedFrames(policy, t, 250, 16); // 4000ms
        t = res.nowMs;
        expect(policy.getEffectiveProfile().tier).toBe("resolution-high");

        // さらに 16 ms を 5 秒継続（計 9 秒）すると full へ復帰する。
        res = feedFrames(policy, t, 320, 16);
        t = res.nowMs;
        expect(policy.getEffectiveProfile().tier).toBe("full");

        // 復帰直後に再び 35 ms が続くと resolution-high へ戻り、full への再復帰が 30 秒保留される。
        policy.recordFrame(t, FULL_CAPS);
        res = feedFrames(policy, t, 100, 35); // ウォームアップ 1s + 低下 2s = 3.5s
        t = res.nowMs;
        expect(policy.getEffectiveProfile().tier).toBe("resolution-high");

        // 16 ms を 12 秒継続しても、30 秒保留中のため full へ戻らない。
        res = feedFrames(policy, t, 750, 16); // 12s
        t = res.nowMs;
        expect(policy.getEffectiveProfile().tier).toBe("resolution-high");

        // さらに 28 秒（合計 40 秒経過）で保留が解け、full へ復帰する。
        res = feedFrames(policy, t, 1750, 16); // 28s
        expect(policy.getEffectiveProfile().tier).toBe("full");
    });

    it("落ち影や省略輪郭が無い条件では効果が同じ段階を飛ばし、OBSでは自動・手動ともfullへ固定する", () => {
        const noOutlineNoShadow: VrmQualityCapabilities = {
            hasReducibleOutlines: false,
            sceneUsesUpperBodyShadows: false,
        };
        const policy = new VrmAdaptiveQualityPolicy({ isObsBrowser: false, autoEnabled: true });
        let t = 0;
        policy.recordFrame(t, noOutlineNoShadow);
        for (let step = 0; step < 5; step += 1) {
            t = feedFrames(policy, t, 100, 35, noOutlineNoShadow).nowMs;
        }
        // 解像度 0.70 以降の輪郭・落ち影段階は変化が無いため resolution-low で止まる。
        expect(policy.getEffectiveProfile().tier).toBe("resolution-low");

        // OBS ブラウザーソースでは高負荷でも手動指定でも full に固定される。
        const obsBrowserPolicy = new VrmAdaptiveQualityPolicy({
            isObsBrowser: true,
            autoEnabled: true,
        });
        obsBrowserPolicy.setMode("reduced-shadows");
        expect(obsBrowserPolicy.isObsLocked()).toBe(true);
        expect(obsBrowserPolicy.getEffectiveProfile().tier).toBe("full");
        feedFrames(obsBrowserPolicy, 0, 200, 40, FULL_CAPS);
        expect(obsBrowserPolicy.getEffectiveProfile().tier).toBe("full");

        // OBS 透過シーン選択時も full に固定され、通常シーンへ戻ると解除される。
        policy.setMode("reduced-outlines");
        expect(policy.getEffectiveProfile().tier).toBe("reduced-outlines");
        policy.setObsSceneLocked(true);
        expect(policy.getEffectiveProfile().tier).toBe("full");
        policy.setObsSceneLocked(false);
        expect(policy.getEffectiveProfile().tier).toBe("reduced-outlines");
    });
});

describe("VrmOutlineQualityController", () => {
    it("同梱2モデルの顔・髪・眼鏡・肌輪郭を保持し、衣服・靴輪郭だけを省略・復元しモデル交換でも整合する", () => {
        // default.vrm + aoi-1.0.7.vrm の実材質名で分類を確認する。
        const faceOutline = makeOutlineMaterial("Face_00_SKIN (Outline)");
        const hairOutline = makeOutlineMaterial("Hair_00_HAIR (Outline)");
        const hairBackOutline = makeOutlineMaterial(
            "N00_000_00_HairBack_00_HAIR (Instance) (Outline)",
        );
        const mouthOutline = makeOutlineMaterial(
            "N00_000_00_FaceMouth_00_FACE (Instance) (Outline)",
        );
        const glassesOutline = makeOutlineMaterial(
            "Accessory_GlassesLowFrame_01_MATCAP (Instance) (Outline)",
        );
        const bodyOutline = makeOutlineMaterial("Body_00_SKIN (Outline)");
        const topsOutline = makeOutlineMaterial("Tops_01_CLOTH (Outline)");
        const shoesOutline = makeOutlineMaterial("N00_001_01_Shoes_01_CLOTH (Instance) (Outline)");
        const preHiddenClothOutline = makeOutlineMaterial("Bottoms_01_CLOTH (Outline)", false);
        const numberedHairClothOutline = makeOutlineMaterial("Hair01_Cloth (Outline)");
        const surfaceTops = makeSurfaceMaterial("Tops_01_CLOTH");

        expect(isReducibleOutlineMaterial(faceOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(hairOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(hairBackOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(mouthOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(glassesOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(bodyOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(numberedHairClothOutline)).toBe(false);
        expect(isReducibleOutlineMaterial(surfaceTops)).toBe(false);
        expect(isReducibleOutlineMaterial(topsOutline)).toBe(true);
        expect(isReducibleOutlineMaterial(shoesOutline)).toBe(true);

        // 省略候補が元から非表示の材質だけなら、自動品質制御向けの省略可能判定は false となる。
        const hiddenOnlyController = new VrmOutlineQualityController();
        hiddenOnlyController.setModel(makeFakeVrm([preHiddenClothOutline]));
        expect(hiddenOnlyController.hasReducibleOutlines()).toBe(false);

        const controller = new VrmOutlineQualityController();
        const modelA = makeFakeVrm([
            faceOutline,
            hairOutline,
            hairBackOutline,
            mouthOutline,
            glassesOutline,
            bodyOutline,
            topsOutline,
            preHiddenClothOutline,
            surfaceTops,
        ]);
        controller.setModel(modelA);
        controller.setOmitSecondaryOutlines(true);

        expect(faceOutline.visible).toBe(true);
        expect(hairOutline.visible).toBe(true);
        expect(hairBackOutline.visible).toBe(true);
        expect(mouthOutline.visible).toBe(true);
        expect(glassesOutline.visible).toBe(true);
        expect(bodyOutline.visible).toBe(true);
        expect(surfaceTops.visible).toBe(true);
        expect(topsOutline.visible).toBe(false);
        expect(preHiddenClothOutline.visible).toBe(false);
        expect(controller.getOmittedOutlineCount()).toBe(1);

        // モデル交換時は旧モデルの元 visible（tops=true, bottoms=false）を復元し、新モデルへ現在段階を即適用する。
        const modelB = makeFakeVrm([shoesOutline]);
        controller.setModel(modelB);
        expect(topsOutline.visible).toBe(true);
        expect(preHiddenClothOutline.visible).toBe(false);
        expect(shoesOutline.visible).toBe(false);
        expect(controller.getOmittedOutlineCount()).toBe(1);

        // 品質復帰で新モデルの輪郭も元通りに戻る。
        controller.setOmitSecondaryOutlines(false);
        expect(shoesOutline.visible).toBe(true);
        expect(controller.getOmittedOutlineCount()).toBe(0);
    });
});

describe("VrmSceneQualityCoordinator と落ち影・計測窓口の連携", () => {
    it("落ち影抑制はシーン切替・描画器再接続後も保持され、停止時にライト位置もシーン方向へ戻る", () => {
        const scene = new Scene();
        const vrmLight = new VRMLight();
        const effects = new VrmIndoorSceneEffects(scene, vrmLight);
        const renderer1 = { shadowMap: { enabled: false }, isWebGPURenderer: true };
        effects.attachRenderer(renderer1);
        effects.setConversationScene("room-shadow");

        const bounds = new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1.6, 0.5));
        const model = makeFakeVrm([makeSurfaceMaterial("Tops_01_CLOTH")]);
        effects.fitModel(model, bounds);
        expect(renderer1.shadowMap.enabled).toBe(true);

        // 品質制御が落ち影を停止すると shadowMap が切れ、ライト位置も正規化されたシーン方向へ戻る。
        effects.setUpperBodyShadowsEnabled(false);
        expect(renderer1.shadowMap.enabled).toBe(false);
        const expectedDir = new Vector3(-3, 4, 3).normalize();
        expect(vrmLight.light.position.distanceTo(expectedDir)).toBeLessThan(1e-5);

        // 別シーンから戻しても、描画器を再構築しても、品質制御の許可状態が維持される。
        effects.setConversationScene("room");
        effects.setConversationScene("room-shadow");
        expect(renderer1.shadowMap.enabled).toBe(false);

        const renderer2 = { shadowMap: { enabled: false }, isWebGPURenderer: true };
        effects.attachRenderer(renderer2);
        expect(renderer2.shadowMap.enabled).toBe(false);

        effects.setUpperBodyShadowsEnabled(true);
        expect(renderer2.shadowMap.enabled).toBe(true);
        // 落ち影シーンから窓辺へ切り替えても、影解除が窓辺の太陽方向を上書きしない。
        const windowEnv = resolveWindowEnvironment(
            { windowMonth: 6, windowHour: 12, windowWeather: "sunny" },
            new Date(2026, 5, 15, 12, 0),
        );
        effects.setConversationScene("room-shadow");
        effects.setConversationScene("window", windowEnv);
        const expectedWindowDir = new Vector3(...windowEnv.lighting.direction).normalize();
        expect(vrmLight.light.position.distanceTo(expectedWindowDir)).toBeLessThan(1e-5);

        // 直接生成の VrmUpperBodyShadows も停止時に方向を復元する。
        const directShadow = new VrmUpperBodyShadows(vrmLight.light, scene, renderer2);
        directShadow.fitModel(model, bounds);
        directShadow.setEnabled(true, [-3, 4, 3]);
        directShadow.setEnabled(false, [-3, 4, 3]);
        expect(vrmLight.light.position.distanceTo(expectedDir)).toBeLessThan(1e-5);
    });

    it("計測ウィンドウAPIから品質段階の固定と状態取得ができ、XR提示中は自動判定を止める", () => {
        const appliedScales: number[] = [];
        const appliedShadows: boolean[] = [];
        const coordinator = new VrmSceneQualityCoordinator({
            autoEnabled: true,
            isObsBrowser: false,
            sceneUsesUpperBodyShadows: () => true,
            applyResolutionScale: (scale) => appliedScales.push(scale),
            applyUpperBodyShadowsAllowed: (allowed) => appliedShadows.push(allowed),
        });
        const topsOutline = makeOutlineMaterial("Tops_01_CLOTH (Outline)");
        coordinator.onModelAdopted(makeFakeVrm([topsOutline]));

        const collector = new VrmRenderMetricsCollector();
        collector.attachQualityControl({
            getSnapshot: () => coordinator.getSnapshot(),
            setQualityMode: (mode) => coordinator.setQualityMode(mode),
        });
        const fakeWindow: {
            __SINCRO_VRM_RENDER_METRICS__?: {
                setQualityTier?: (mode: "auto" | "reduced-shadows" | "full") => void;
                getSnapshot: () => {
                    quality?: { effectiveTier: string; omittedOutlineCount: number };
                };
            };
        } = {};
        vi.stubGlobal("window", fakeWindow);
        const uninstall = installVrmRenderMetricsWindowApi(collector);

        fakeWindow.__SINCRO_VRM_RENDER_METRICS__?.setQualityTier?.("reduced-shadows");
        expect(topsOutline.visible).toBe(false);
        expect(appliedScales[appliedScales.length - 1]).toBe(0.7);
        expect(appliedShadows[appliedShadows.length - 1]).toBe(false);
        expect(fakeWindow.__SINCRO_VRM_RENDER_METRICS__?.getSnapshot().quality).toMatchObject({
            effectiveTier: "reduced-shadows",
            omittedOutlineCount: 1,
        });

        // XR 提示中は高負荷フレームが来ても auto 判定を進めない。
        fakeWindow.__SINCRO_VRM_RENDER_METRICS__?.setQualityTier?.("auto");
        for (let i = 0; i < 120; i += 1) {
            coordinator.onAnimationFrame(i * 40, true);
        }
        expect(coordinator.getSnapshot().effectiveTier).toBe("full");

        // OBS 透過シーン固定時は端末 DPR 2 が維持され、手動スケール指定でも縮小されない。
        vi.stubGlobal("window", { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 2 });
        const obsUpdate = resolveScenePixelRatioUpdate({
            currentScale: 1,
            requestedScale: 0.7,
            obsLocked: true,
            currentRendererPixelRatio: 1.5,
        });
        expect(obsUpdate.effectiveScale).toBe(1);
        expect(obsUpdate.nextPixelRatio).toBe(2);
        expect(obsUpdate.shouldResize).toBe(true);

        // 計測基盤と自動品質制御が同一の performance.now() フレーム開始時刻を共有する。
        let nowMs = 1000;
        vi.spyOn(performance, "now").mockImplementation(() => nowMs);
        const sharedCollector = new VrmRenderMetricsCollector();
        sharedCollector.start();
        const observedStarts: number[] = [];
        const stubRenderer = {
            domElement: {} as HTMLCanvasElement, // reason: executeVrmSceneFrame の統計取得のみを検証する最小スタブ。
            xr: { enabled: false },
            shadowMap: { enabled: false },
            outputColorSpace: "srgb",
            info: { render: { drawCalls: 10, triangles: 20000 } },
            setSize: vi.fn(),
            setPixelRatio: vi.fn(),
            getPixelRatio: () => 1,
            setAnimationLoop: vi.fn(),
            render: vi.fn(),
            backend: { isWebGLBackend: true },
        };
        executeVrmSceneFrame({
            renderer: stubRenderer,
            scene: new Scene(),
            camera: new Scene() as unknown as Parameters<typeof executeVrmSceneFrame>[0]["camera"], // reason: render はモック関数でありカメラ本体を参照しない。
            renderMetrics: sharedCollector,
            updateScene: () => {
                nowMs += 1;
            },
            vrmCharacterManager: {
                update: () => {
                    nowMs += 2;
                },
                getLatestLiveInputTiming: () => undefined,
            },
            onFrameStart: (ts) => observedStarts.push(ts),
        });
        nowMs = 1030;
        executeVrmSceneFrame({
            renderer: stubRenderer,
            scene: new Scene(),
            camera: new Scene() as unknown as Parameters<typeof executeVrmSceneFrame>[0]["camera"], // reason: render はモック関数でありカメラ本体を参照しない。
            renderMetrics: sharedCollector,
            updateScene: () => {},
            vrmCharacterManager: { update: () => {}, getLatestLiveInputTiming: () => undefined },
            onFrameStart: (ts) => observedStarts.push(ts),
        });
        expect(observedStarts).toEqual([1000, 1030]);
        expect(sharedCollector.getSnapshot().frameIntervalMs?.median).toBeCloseTo(30, 5);

        uninstall();
        coordinator.dispose();
        expect(topsOutline.visible).toBe(true);
    });
});
