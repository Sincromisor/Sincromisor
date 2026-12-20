/**
 * 読み込んだ候補 VRM モデルの検証・メッシュ最適化・初期フレーミング・顔アイコン準備を担う。
 * 既存モデルの所有と交換調停を担う `VRMCharacterManager` から候補準備手順を分離している。
 */
import { type VRM, VRMUtils } from "@pixiv/three-vrm";
import { Box3, type Scene } from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { frontendLogger } from "../../shared/logging/appLogger";
import { toMinimalAvatarMotionProfile } from "../avatarProfile/avatarMotionProfileClone";
import type { AvatarMotionProfile } from "../avatarProfile/avatarMotionProfileTypes";
import type { MinimalAvatarMotionProfile } from "../avatarProfile/minimalAvatarMotionProfile";
import type { VRMCamera } from "../scene/vrmCamera";
import type { VRMDiagnostics } from "./vrmDiagnostics";
import { applyInitialUpperBodyFraming } from "./vrmInitialUpperBodyFraming";
import type { createVrmModelRuntime } from "./vrmModelRuntime";
import { getVrmPortrait, type PrepareVrmPortrait } from "./vrmPortraitImage";

/** VRM読込・表示設定と、呼び出し側が所有する任意の診断通知先。 */
export type VRMCharacterManagerOptions = {
    diagnostics?: VRMDiagnostics;
    scene: Scene;
    vrmCamera: VRMCamera;
    vrmUrl: string;
    /** 読込終端で呼ぶ冪等な終了通知を返す。外部URLの場合は省略できる。 */
    retainVrmUrl?: (url: string) => () => void;
    preparePortrait?: PrepareVrmPortrait;
    loadSignal?: AbortSignal;
    enableInitialUpperBodyFraming?: boolean;
    /** 採用するモデルとワールド座標の境界を床影の配置へ通知する。 */
    onModelBounds?: (vrm: VRM, bounds: Box3) => void;
    /** モデルの採用確定・破棄を通知する。品質制御の輪郭復元と適用に用いる。 */
    onModelAdopted?: (vrm: VRM | undefined) => void;
};

/** GLTF の `userData.vrm` が VRM 1.0 インスタンスとして最低限の構造を持つか検証する。 */
export function isLoadedVrm(value: unknown): value is VRM {
    return !!value && typeof value === "object" && "scene" in value && "humanoid" in value;
}

/** 顔アイコンの事前生成を失敗してもモデル読込全体を止めずに実行する。 */
export async function prepareVrmPortraitSafely(
    preparePortrait: PrepareVrmPortrait | undefined,
    candidate: VRM,
    isCurrent: () => boolean,
    url: string,
): Promise<(() => void) | undefined> {
    if (!preparePortrait) return undefined;
    try {
        return await preparePortrait(() => getVrmPortrait(candidate), isCurrent, url);
    } catch (error) {
        frontendLogger.warn("Failed to prepare VRM portrait.", { error });
        return undefined;
    }
}

/** 候補 GLTF/VRM のメッシュ・骨格最適化、影設定、初期フレーミングとプロファイル抽出を行う。 */
export function prepareCandidateVrmScene(params: {
    gltf: GLTF;
    candidate: VRM;
    runtime: ReturnType<typeof createVrmModelRuntime>;
    visible: boolean;
    vrmCamera: VRMCamera;
    enableInitialUpperBodyFraming: boolean;
    onModelBounds?: (vrm: VRM, bounds: Box3) => void;
    diagnostics?: VRMDiagnostics;
    isCurrent: () => boolean;
}): {
    profile?: AvatarMotionProfile;
    minimalProfile?: MinimalAvatarMotionProfile;
} {
    const { gltf, candidate, runtime, visible, vrmCamera, enableInitialUpperBodyFraming } = params;
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.combineMorphs(candidate);
    candidate.scene.visible = visible;
    candidate.scene.traverse((object) => {
        object.castShadow = true;
    });
    const profile = runtime.sincroPoseRetargeter.getAvatarMotionProfile();
    const minimalProfile = profile ? toMinimalAvatarMotionProfile(profile) : undefined;
    params.diagnostics?.onAvatarMotionProfile?.(minimalProfile);
    if (!params.isCurrent()) throw new DOMException("Model loading cancelled", "AbortError");
    if (enableInitialUpperBodyFraming || params.onModelBounds) {
        candidate.scene.updateMatrixWorld(true);
        const bounds = new Box3().setFromObject(candidate.scene);
        if (enableInitialUpperBodyFraming)
            applyInitialUpperBodyFraming(candidate, vrmCamera, bounds);
        params.onModelBounds?.(candidate, bounds);
    }
    return { profile, minimalProfile };
}
