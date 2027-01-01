import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { Object3D } from "three";
import { describe, expect, it } from "vitest";
import { CHARACTER_IDLE_MOTION_CONFIG } from "../characterMotionConfig";
import { LegBoneController } from "../legBoneController";

function createLegVrm(): { vrm: VRM; nodes: Record<string, Object3D> } {
    const names: VRMHumanBoneName[] = [
        "leftUpperLeg",
        "leftLowerLeg",
        "rightUpperLeg",
        "rightLowerLeg",
        "leftFoot",
        "rightFoot",
    ];
    const nodes: Record<string, Object3D> = {};
    for (const name of names) {
        nodes[name] = new Object3D();
    }
    const vrm = {
        humanoid: {
            getNormalizedBoneNode: (name: VRMHumanBoneName) => nodes[name],
        },
    } as unknown as VRM; // reason: 脚ボーンの正規化ノード参照だけを満たすテスト用最小VRMダミー。
    return { vrm, nodes };
}

describe("LegBoneController", () => {
    it("ノイズ連動で左右両脚を協調して揺らし、固定周期で反復しない", () => {
        const { vrm, nodes } = createLegVrm();
        const controller = new LegBoneController(vrm);

        controller.update(0.8);
        const firstLeftLeg = nodes.leftUpperLeg.rotation.clone();
        const firstRightKnee = nodes.rightLowerLeg.rotation.x;

        controller.update(0.8 + CHARACTER_IDLE_MOTION_CONFIG.legs.swayPeriodSeconds);
        const secondLeftLeg = nodes.leftUpperLeg.rotation.clone();
        const secondRightKnee = nodes.rightLowerLeg.rotation.x;

        expect(firstLeftLeg.x).not.toBeCloseTo(secondLeftLeg.x, 6);
        expect(firstLeftLeg.z).not.toBeCloseTo(secondLeftLeg.z, 6);
        expect(firstRightKnee).not.toBeCloseTo(secondRightKnee, 6);
    });

    it("一部または全ての脚ボーンが欠損しても例外を投げない", () => {
        const emptyVrm = {
            humanoid: {
                getNormalizedBoneNode: () => undefined,
            },
        } as unknown as VRM; // reason: 欠損ボーン耐性を確かめるテスト用最小VRMダミー。
        const controller = new LegBoneController(emptyVrm);
        expect(() => controller.update(1.5)).not.toThrow();
    });
});
