import type { VRMHumanBoneName } from "@pixiv/three-vrm";
import { Euler, Quaternion } from "three";
import type { MinimalAvatarMotionProfile } from "../avatarProfile/minimalAvatarMotionProfile";
import { composeVrmPose } from "../vrmPose/vrmPoseComposer";
import type {
    VrmPoseComposerResult,
    VrmPoseLayer,
    VrmPoseQuaternion,
} from "../vrmPose/vrmPoseTypes";
import type { CharacterMotionBone } from "./characterMotionBones";
import {
    type CharacterMotionTorsoShoulderMotionInput,
    createDistributedTorsoOffsets,
    leftShoulderOffset,
    rightShoulderOffset,
    type TorsoDistribution,
} from "./characterMotionTorsoOffsets";

export type { CharacterMotionTorsoShoulderMotionInput } from "./characterMotionTorsoOffsets";
export { chatTorsoOffsets } from "./chatTorsoIdleMotion";

/**
 * torso / shoulder selected-bone composer application の入力境界。
 *
 * `bones` は captured normalized bone node と base rotation、`profile` は optional bone と torso distribution の
 * 正本である。欠損 bone は layer 生成時に無視または composer suppression へ落とし、head / neck / leg /
 * expression / finger はこの境界へ入れない。
 */
export type CharacterMotionTorsoShoulderComposerInput = {
    bones: ReadonlyMap<string, CharacterMotionBone | undefined>;
    motion: CharacterMotionTorsoShoulderMotionInput;
    profile: MinimalAvatarMotionProfile;
};

/**
 * selected-bone runtime application 用に合成済み composer result と rollback warning を返す。
 *
 * caller は `result.finalPose` のうち torso / shoulder と missing shoulder fallback の upperArm だけを適用する。
 * `warnings` は invalid distribution や owned-bone conflict を Debug Console summary へ渡すための短い reason code。
 */
export type CharacterMotionTorsoShoulderComposerApplicationResult = {
    result: VrmPoseComposerResult;
    warnings: string[];
};

const TORSO_SHOULDER_OWNED_BONES: VRMHumanBoneName[] = [
    "spine",
    "chest",
    "upperChest",
    "leftShoulder",
    "rightShoulder",
];

/**
 * `CharacterMotionTorsoApplier` 相当の torso / shoulder 入力を composer layer に変換する。
 *
 * 入力境界は orchestrator が既に持つ authored motion scalar、retarget frame、captured base rotation、
 * `MinimalAvatarMotionProfile` に限定する。`AvatarMotionProfile.torso.distribution` 由来の
 * minimal profile distribution を torso 分配の正本にし、optional bone が欠損しても layer 生成では throw しない。
 * head / neck / leg / expression / finger は owned bone に含めない。
 */
export function createTorsoShoulderComposerLayer(
    input: CharacterMotionTorsoShoulderComposerInput,
): { layer: VrmPoseLayer; warnings: string[] } {
    const distribution = resolveTorsoDistribution(input.profile);
    const pose = createTorsoShoulderPose(input, distribution.distribution);
    return {
        layer: {
            id: "production:torso-shoulder",
            kind: "tracking",
            blendMode: "override",
            weight: 1,
            pose,
            ownedBones: [...TORSO_SHOULDER_OWNED_BONES],
        },
        warnings: distribution.warnings,
    };
}

/**
 * torso / shoulder composer layer を合成し、runtime が selected bone だけへ適用できる result にする。
 *
 * `composeVrmPose()` の full `finalPose` は返すが、caller は torso / shoulder と missing shoulder fallback の
 * upperArm だけを読む。`vrm.humanoid.setNormalizedPose()` は呼ばず、direct controller rollback は caller が
 * `warnings` を見て判断する。
 */
export function composeTorsoShoulderApplication(
    input: CharacterMotionTorsoShoulderComposerInput,
): CharacterMotionTorsoShoulderComposerApplicationResult {
    const { layer, warnings } = createTorsoShoulderComposerLayer(input);
    const result = composeVrmPose({
        layers: [layer],
        profile: input.profile,
    });
    return {
        result,
        warnings: [...warnings, ...result.warnings],
    };
}

function createTorsoShoulderPose(
    input: CharacterMotionTorsoShoulderComposerInput,
    distribution: TorsoDistribution,
): Partial<Record<VRMHumanBoneName, VrmPoseQuaternion>> {
    const torso = createDistributedTorsoOffsets(input.motion, distribution);
    return {
        spine: boneQuaternion(input.bones.get("spine"), torso.spine),
        chest: boneQuaternion(input.bones.get("chest"), torso.chest),
        upperChest: boneQuaternion(input.bones.get("upperChest"), torso.upperChest),
        leftShoulder: boneQuaternion(
            input.bones.get("leftShoulder") ?? input.bones.get("leftUpperArm"),
            leftShoulderOffset(input.motion),
        ),
        rightShoulder: boneQuaternion(
            input.bones.get("rightShoulder") ?? input.bones.get("rightUpperArm"),
            rightShoulderOffset(input.motion),
        ),
    };
}

function resolveTorsoDistribution(profile: MinimalAvatarMotionProfile): {
    distribution: TorsoDistribution;
    warnings: string[];
} {
    const profileDistribution = profile.torso.distribution;
    if (isValidDistribution(profileDistribution)) {
        return { distribution: profileDistribution, warnings: [] };
    }
    return {
        distribution: defaultTorsoDistribution(profile),
        warnings: ["invalid_torso_distribution_profile_defaulted"],
    };
}

function isValidDistribution(distribution: TorsoDistribution): boolean {
    const values = [distribution.spine, distribution.chest, distribution.upperChest];
    return (
        values.every((value) => Number.isFinite(value) && value >= 0) &&
        Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) <= 0.001
    );
}

function defaultTorsoDistribution(profile: MinimalAvatarMotionProfile): TorsoDistribution {
    if (profile.optionalBones.upperChest) {
        return { spine: 0.25, chest: 0.4, upperChest: 0.35 };
    }
    return { spine: 0.35, chest: 0.65, upperChest: 0 };
}

function boneQuaternion(
    bone: CharacterMotionBone | undefined,
    offset: { x: number; y: number; z: number },
): VrmPoseQuaternion | undefined {
    if (!bone) {
        return undefined;
    }
    const quaternion = new Quaternion().setFromEuler(
        new Euler(
            bone.baseRotation.x + offset.x,
            bone.baseRotation.y + offset.y,
            bone.baseRotation.z + offset.z,
            "XYZ",
        ),
    );
    return {
        x: quaternion.x,
        y: quaternion.y,
        z: quaternion.z,
        w: quaternion.w,
    };
}
