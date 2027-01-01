import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import type { Object3D } from "three";
import { Euler, MathUtils, Vector3 } from "three";
import { CharacterGaze } from "../../features/gaze/characterGaze/characterGaze";
import type { SincroFaceRetargetFrame } from "../retargeting/sincroFaceRetargeter";
import type { VRMCamera } from "../scene/vrmCamera";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";
import {
    advanceHeadSpeechOffset,
    clampHeadTargetYaw,
    createHeadSpeechMotionState,
    HEAD_MOTION_CONFIG,
    type HeadRotationOffset,
    stepFirstOrderLag,
} from "./headBoneMotion";

/** `HeadBoneController` の初期化オプション。テストでは `random` を注入できる。 */
export type HeadBoneControllerOptions = {
    random?: () => number;
};

/**
 * 頭部・首ボーンの追従と発話動作を制御する。
 *
 * `sincro` 顔リターゲット時は `applySincroFaceMotion` が `upperChest`/`neck`/`head` を直接駆動する。
 * `chat` モード時は視線・カメラ目標の全経路を `deltaMs` ベースの一次遅れへ統一し、
 * `head` と `neck` の両方を持つモデルでは角度を分配して「目先行 → 頭 → 首」の遅延追従を行う。
 */
export class HeadBoneController {
    private readonly position: Vector3 = new Vector3(0, 0, 0);
    private readonly scale: Vector3 = new Vector3(1, 1, 1);
    private readonly tempWorldPosition = new Vector3();
    private readonly headStageRotation = new Euler(0, 0, 0);
    private readonly neckStageRotation = new Euler(0, 0, 0);
    private readonly speechState = createHeadSpeechMotionState();
    private readonly vrm: VRM;
    private readonly vrmCamera: VRMCamera;
    private readonly random: () => number;
    private readonly headControlNode: Object3D | undefined;
    private readonly chatHeadBone: CapturedHeadBone | undefined;
    private readonly chatNeckBone: CapturedHeadBone | undefined;
    private readonly sincroHeadNodes = new Map<SincroHeadBoneName, CapturedHeadBone>();
    private readonly characterGaze: CharacterGaze;
    private lastUpdateAtMs: number | undefined;

    constructor(vrm: VRM, vrmCamera: VRMCamera, options?: HeadBoneControllerOptions) {
        this.vrm = vrm;
        this.vrmCamera = vrmCamera;
        this.random = options?.random ?? Math.random;
        this.headControlNode = this.getHeadControlNode();
        this.captureSincroHeadBones();
        this.chatHeadBone = this.sincroHeadNodes.get("head");
        this.chatNeckBone = this.sincroHeadNodes.get("neck");
        this.characterGaze = CharacterGaze.getManager();
    }

    /** 非表示休止などからの再開時に前回更新時刻と発話ビート状態を初期化する。 */
    resetClock(): void {
        this.lastUpdateAtMs = undefined;
        this.speechState.beatStartedAtMs = undefined;
    }

    /** 頭部・首の追従と発話時の動きを合成し、制御対象のボーンへ反映する。 */
    update(snapshot?: CharacterBehaviorSnapshot, sincroFace?: SincroFaceRetargetFrame): void {
        if (!this.headControlNode) return;
        const rawNowMs = snapshot?.nowMs ?? performance.now();
        const nowMs = Number.isFinite(rawNowMs) ? rawNowMs : (this.lastUpdateAtMs ?? 0);
        const rawDeltaMs =
            this.lastUpdateAtMs === undefined ? 1000 / 60 : nowMs - this.lastUpdateAtMs;
        const deltaMs = Number.isFinite(rawDeltaMs)
            ? MathUtils.clamp(rawDeltaMs, 1, 100)
            : 1000 / 60;
        this.lastUpdateAtMs = nowMs;
        if (
            snapshot?.motionPolicy.allowFaceRetarget &&
            snapshot.faceMotion.trackingEnabled &&
            sincroFace
        ) {
            this.applySincroFaceMotion(sincroFace);
            return;
        }

        const followTarget = this.resolveFollowTarget(snapshot);
        this.advanceFollowStages(followTarget, deltaMs);
        const speechOffset = snapshot?.motionPolicy.allowAiSpeechGesture
            ? advanceHeadSpeechOffset({
                  state: this.speechState,
                  snapshot,
                  nowMs,
                  deltaMs,
                  random: this.random,
              })
            : { x: 0, y: 0, z: 0 };
        this.applyChatRotations(speechOffset);
    }

    private resolveFollowTarget(snapshot?: CharacterBehaviorSnapshot): FollowTarget {
        if (
            snapshot?.motionPolicy.allowGazeMotion &&
            (snapshot.gaze.trackingEnabled || this.characterGaze.modelIsLoaded())
        ) {
            return this.resolveGazeFollowTarget(snapshot.gaze);
        }

        // カメラ未追跡時も直接代入せず、同じ deltaMs 一次遅れで滑らかに追従させる。
        const target = this.vrmCamera.headTargetPosition ?? this.vrmCamera.camera.position;
        const origin = this.headControlNode
            ? this.headControlNode.getWorldPosition(this.tempWorldPosition)
            : this.tempWorldPosition.set(0, 0, 0);
        const { x, y, z } = origin.subVectors(target, origin);
        return {
            rx: -Math.atan2(y, Math.hypot(x, z)) / 2,
            ry: clampHeadTargetYaw(Math.atan2(x, z)),
            headTimeConstantMs: HEAD_MOTION_CONFIG.cameraHeadTimeConstantMs,
            neckTimeConstantMs: HEAD_MOTION_CONFIG.cameraNeckTimeConstantMs,
        };
    }

    private resolveGazeFollowTarget(gaze: CharacterBehaviorSnapshot["gaze"]): FollowTarget {
        const targetX = gaze.detected && Number.isFinite(gaze.targetX) ? gaze.targetX : 0.5;
        const targetY = gaze.detected && Number.isFinite(gaze.targetY) ? gaze.targetY : 0.5;
        return {
            rx: MathUtils.clamp(
                (targetY - 0.5) * HEAD_MOTION_CONFIG.gazePitchGainRad,
                -HEAD_MOTION_CONFIG.gazePitchMaxRad,
                HEAD_MOTION_CONFIG.gazePitchMaxRad,
            ),
            ry: MathUtils.clamp(
                -(targetX - 0.5) * HEAD_MOTION_CONFIG.gazeYawGainRad,
                -HEAD_MOTION_CONFIG.gazeYawMaxRad,
                HEAD_MOTION_CONFIG.gazeYawMaxRad,
            ),
            headTimeConstantMs: gaze.detected
                ? HEAD_MOTION_CONFIG.headFollowTimeConstantMs
                : HEAD_MOTION_CONFIG.headFallbackTimeConstantMs,
            neckTimeConstantMs: gaze.detected
                ? HEAD_MOTION_CONFIG.neckFollowTimeConstantMs
                : HEAD_MOTION_CONFIG.neckFallbackTimeConstantMs,
        };
    }

    private advanceFollowStages(target: FollowTarget, deltaMs: number): void {
        const hasSplitRig = Boolean(this.chatHeadBone && this.chatNeckBone);
        const headShare = hasSplitRig ? HEAD_MOTION_CONFIG.headShareRatio : 1;
        const neckShare = hasSplitRig ? HEAD_MOTION_CONFIG.neckShareRatio : 0;

        this.headStageRotation.x = stepFirstOrderLag(
            this.headStageRotation.x,
            target.rx * headShare,
            deltaMs,
            target.headTimeConstantMs,
        );
        this.headStageRotation.y = stepFirstOrderLag(
            this.headStageRotation.y,
            target.ry * headShare,
            deltaMs,
            target.headTimeConstantMs,
        );
        this.neckStageRotation.x = stepFirstOrderLag(
            this.neckStageRotation.x,
            target.rx * neckShare,
            deltaMs,
            target.neckTimeConstantMs,
        );
        this.neckStageRotation.y = stepFirstOrderLag(
            this.neckStageRotation.y,
            target.ry * neckShare,
            deltaMs,
            target.neckTimeConstantMs,
        );
    }

    private applyChatRotations(speechOffset: HeadRotationOffset): void {
        if (this.chatHeadBone && this.chatNeckBone) {
            const hs = HEAD_MOTION_CONFIG.headShareRatio;
            const ns = HEAD_MOTION_CONFIG.neckShareRatio;
            this.chatNeckBone.node.rotation.set(
                this.chatNeckBone.baseRotation.x + this.neckStageRotation.x + speechOffset.x * ns,
                this.chatNeckBone.baseRotation.y + this.neckStageRotation.y + speechOffset.y * ns,
                this.chatNeckBone.baseRotation.z + speechOffset.z * ns,
            );
            this.chatHeadBone.node.rotation.set(
                this.chatHeadBone.baseRotation.x + this.headStageRotation.x + speechOffset.x * hs,
                this.chatHeadBone.baseRotation.y + this.headStageRotation.y + speechOffset.y * hs,
                this.chatHeadBone.baseRotation.z + speechOffset.z * hs,
            );
            return;
        }
        if (!this.headControlNode) {
            return;
        }
        this.headControlNode.position.copy(this.position);
        this.headControlNode.rotation.set(
            this.headStageRotation.x + speechOffset.x,
            this.headStageRotation.y + speechOffset.y,
            speechOffset.z,
        );
        this.headControlNode.scale.copy(this.scale);
    }

    private getHeadControlNode(): Object3D | undefined {
        const fallbackOrder: VRMHumanBoneName[] = ["neck", "head", "upperChest", "chest", "spine"];
        for (const name of fallbackOrder) {
            const node = this.vrm.humanoid.getNormalizedBoneNode(name);
            if (node) {
                // neck が無いVRMでは head/chest 系ボーンを代替するため、local position/scale は保持する。
                this.position.copy(node.position);
                this.scale.copy(node.scale);
                return node;
            }
        }
        return undefined;
    }

    private captureSincroHeadBones(): void {
        for (const name of ["upperChest", "neck", "head"] as const) {
            const node = this.vrm.humanoid.getNormalizedBoneNode(name);
            if (!node) {
                continue;
            }
            this.sincroHeadNodes.set(name, {
                node,
                baseRotation: node.rotation.clone(),
            });
        }
    }

    private applySincroFaceMotion(sincroFace: SincroFaceRetargetFrame): void {
        const appliedNodes = new Set<Object3D>();
        this.applySincroBone("upperChest", sincroFace.head.upperChest, appliedNodes);
        this.applySincroBone("neck", sincroFace.head.neck, appliedNodes);
        this.applySincroBone("head", sincroFace.head.head, appliedNodes);
        if (appliedNodes.size > 0 || !this.headControlNode) {
            return;
        }

        // neck/head/upperChest が無いモデルでは、chat 用 fallback ボーンに合算して安全に追従させる。
        this.headControlNode.rotation.set(
            sincroFace.head.upperChest.x + sincroFace.head.neck.x + sincroFace.head.head.x,
            sincroFace.head.upperChest.y + sincroFace.head.neck.y + sincroFace.head.head.y,
            sincroFace.head.upperChest.z + sincroFace.head.neck.z + sincroFace.head.head.z,
        );
    }

    private applySincroBone(
        name: SincroHeadBoneName,
        rotation: HeadRotationOffset,
        appliedNodes: Set<Object3D>,
    ): void {
        const bone = this.sincroHeadNodes.get(name);
        if (!bone) {
            return;
        }
        bone.node.rotation.set(
            bone.baseRotation.x + rotation.x,
            bone.baseRotation.y + rotation.y,
            bone.baseRotation.z + rotation.z,
        );
        appliedNodes.add(bone.node);
    }
}

type FollowTarget = {
    rx: number;
    ry: number;
    headTimeConstantMs: number;
    neckTimeConstantMs: number;
};

type SincroHeadBoneName = "upperChest" | "neck" | "head";

type CapturedHeadBone = {
    node: Object3D;
    baseRotation: Euler;
};
