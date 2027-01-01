import type { Euler, Object3D, Vector3 } from "three";
import { MathUtils } from "three";
import { CHARACTER_IDLE_MOTION_CONFIG } from "./characterMotionConfig";

/** VRM内部更新後に腰だけを復元し、上半身の最終姿勢適用とは独立に配置を保つ。 */
export class CharacterRootStabilizer {
    private readonly baseRotation: Euler | undefined;

    /** 正規化済み腰ボーンの読込時回転を保存する。欠損モデルでは更新を行わない。 */
    constructor(private readonly hips: Object3D | undefined) {
        this.baseRotation = hips?.rotation.clone();
    }

    /**
     * 親座標系の基準位置と読込時回転へ戻し、必要に応じて微細な Y 軸マイクロバウンスを重ねる。
     *
     * `offsetY`（メートル）は非有限値を `0` として扱い、安全上限 `±maxBounceOffsetMeters` に制限する。
     * 既定値 `0` では基準位置へ完全に復元し、上半身ボーンは変更しない。
     */
    update(basePosition: Vector3, offsetY = 0): void {
        if (!this.hips || !this.baseRotation) {
            return;
        }
        const maxOffset = CHARACTER_IDLE_MOTION_CONFIG.hips.maxBounceOffsetMeters;
        const clampedOffsetY = Number.isFinite(offsetY)
            ? MathUtils.clamp(offsetY, -maxOffset, maxOffset)
            : 0;
        this.hips.position.set(basePosition.x, basePosition.y + clampedOffsetY, basePosition.z);
        this.hips.rotation.copy(this.baseRotation);
    }
}
