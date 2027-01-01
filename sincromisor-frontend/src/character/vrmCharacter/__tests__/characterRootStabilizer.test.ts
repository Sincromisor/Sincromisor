import { Object3D, Vector3 } from "three";
import { expect, it } from "vitest";
import { CHARACTER_IDLE_MOTION_CONFIG } from "../characterMotionConfig";
import { CharacterRootStabilizer } from "../characterRootStabilizer";

it("腰の位置と初期回転だけを復元し、欠損ボーンでは何もしない", () => {
    const hips = new Object3D();
    const spine = new Object3D();
    hips.add(spine);
    hips.rotation.set(0.1, 0.2, 0.3);
    const initial = hips.rotation.clone();
    const stabilizer = new CharacterRootStabilizer(hips);
    hips.rotation.set(1, 2, 3);
    spine.rotation.set(0.4, 0.5, 0.6);
    const upperBody = spine.rotation.clone();
    const position = new Vector3(2, 3, 4);
    stabilizer.update(position);
    expect(hips.position.equals(position)).toBe(true);
    expect(hips.rotation.equals(initial)).toBe(true);
    expect(spine.rotation.equals(upperBody)).toBe(true);
    expect(() => new CharacterRootStabilizer(undefined).update(position)).not.toThrow();
});

it("微細な Y 軸オフセットを安全上限内で適用し、非有限値は 0 に戻す", () => {
    const hips = new Object3D();
    const stabilizer = new CharacterRootStabilizer(hips);
    const base = new Vector3(1, 2, 3);
    const maxOffset = CHARACTER_IDLE_MOTION_CONFIG.hips.maxBounceOffsetMeters;

    stabilizer.update(base, 0.003);
    expect(hips.position.x).toBe(1);
    expect(hips.position.y).toBeCloseTo(2.003, 6);
    expect(hips.position.z).toBe(3);

    stabilizer.update(base, 0.5);
    expect(hips.position.y).toBeCloseTo(2 + maxOffset, 6);

    stabilizer.update(base, -0.5);
    expect(hips.position.y).toBeCloseTo(2 - maxOffset, 6);

    stabilizer.update(base, Number.NaN);
    expect(hips.position.y).toBe(2);
});
