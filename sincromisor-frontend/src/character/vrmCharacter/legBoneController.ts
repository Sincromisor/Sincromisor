import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import type { Object3D } from "three";
import { MathUtils } from "three";
import { CHARACTER_IDLE_MOTION_CONFIG } from "./characterMotionConfig";
import { sampleOrganicBreathState } from "./chatTorsoIdleMotion";
import { sampleMotionNoise } from "./organicMotionNoise";

/*
    Humanoid bones: https://docs.unity3d.com/ja/2019.4/ScriptReference/HumanBodyBones.html
 */

const LEG_MICRO_NOISE_CHANNEL = 53;

/**
 * 脚・足の待機姿勢を更新するコントローラー。
 *
 * 体幹と同じ呼吸・重心揺れノイズを左右の脚で協調させて受け、
 * 片脚だけの機械的な反復ではなく自然な体重移動を小さく表現する。
 */
export class LegBoneController {
    private vrm: VRM;

    constructor(vrm: VRM) {
        this.vrm = vrm;
    }

    /** 毎フレーム、呼吸・重心ノイズに連動した脚の待機姿勢と足先向きを更新する。 */
    update(elapsedSeconds: number): void {
        const legs = CHARACTER_IDLE_MOTION_CONFIG.legs;
        const { breathWave, sideWave } = sampleOrganicBreathState(elapsedSeconds);
        const kneeMicro = sampleMotionNoise(
            elapsedSeconds,
            legs.noiseFrequencyHz,
            LEG_MICRO_NOISE_CHANNEL,
            2,
        );
        const breathEase = breathWave * 0.35;

        this.getNode("leftUpperLeg")?.rotation.set(
            MathUtils.degToRad(-3) + (-sideWave * 0.4 + breathEase * 0.25) * legs.kneeSwayRad,
            MathUtils.degToRad(-5),
            MathUtils.degToRad(-3) + sideWave * legs.hipSwayRad,
        );
        this.getNode("leftLowerLeg")?.rotation.set(
            MathUtils.degToRad(6) - (sideWave * 0.65 + kneeMicro * 0.35) * legs.kneeSwayRad,
            0,
            MathUtils.degToRad(5),
        );

        this.getNode("rightUpperLeg")?.rotation.set(
            MathUtils.degToRad(-4) + (sideWave * 0.5 - breathEase * 0.25) * legs.kneeSwayRad,
            MathUtils.degToRad(5),
            MathUtils.degToRad(2) + sideWave * legs.hipSwayRad,
        );
        this.getNode("rightLowerLeg")?.rotation.set(
            MathUtils.degToRad(20) + (sideWave + kneeMicro * 0.45) * legs.kneeSwayRad,
            MathUtils.degToRad(5),
            MathUtils.degToRad(-3),
        );

        // つま先を内側に向けたまま、重心移動の向きに合わせて左右の足首で逆相の微調整を行う。
        this.getNode("leftFoot")?.rotation.set(
            MathUtils.degToRad(-3) + sideWave * legs.footSwayRad * 0.55,
            MathUtils.degToRad(-10),
            0,
        );
        this.getNode("rightFoot")?.rotation.set(
            MathUtils.degToRad(-8) - sideWave * legs.footSwayRad,
            MathUtils.degToRad(3),
            0,
        );
    }

    private getNode(name: VRMHumanBoneName): Object3D | undefined {
        return this.vrm.humanoid.getNormalizedBoneNode(name) ?? undefined;
    }
}
