import type { VRM } from "@pixiv/three-vrm";
import {
    Box3,
    CircleGeometry,
    Float32BufferAttribute,
    Mesh,
    MeshBasicMaterial,
    Vector3,
} from "three";

/** 通常シーンが所有する薄い床影。頂点の透明度で縁をぼかし、モデル交換時だけ位置と寸法を更新する。 */
export class VrmContactShadow extends Mesh<CircleGeometry, MeshBasicMaterial> {
    constructor() {
        const geometry = new CircleGeometry(1, 48);
        geometry.rotateX(-Math.PI / 2);
        // 円の先頭頂点は中心、以降は外周。色のアルファを半径方向に補間する。
        const colors = new Float32Array(geometry.getAttribute("position").count * 4).fill(1);
        for (let i = 7; i < colors.length; i += 4) colors[i] = 0;
        geometry.setAttribute("color", new Float32BufferAttribute(colors, 4));
        super(
            geometry,
            new MeshBasicMaterial({
                color: 0x4d433d,
                opacity: 0.36,
                vertexColors: true,
                transparent: true,
                depthWrite: false,
            }),
        );
        this.scale.setScalar(0);
        this.renderOrder = -1;
    }

    /** 足首とつま先の範囲を囲み、床面の高さと足回りの余白は読込時の全身寸法から求める。 */
    fitModel(vrm: VRM, bounds: Box3): void {
        const height = bounds.getSize(new Vector3()).y;
        if (!Number.isFinite(height) || height <= 0) {
            this.scale.setScalar(0);
            return;
        }
        const feet = new Box3();
        const point = new Vector3();
        for (const bone of ["leftFoot", "rightFoot", "leftToes", "rightToes"] as const) {
            const node = vrm.humanoid.getNormalizedBoneNode(bone);
            if (node) feet.expandByPoint(node.getWorldPosition(point));
        }
        (feet.isEmpty() ? bounds : feet).getCenter(this.position);
        this.position.y = bounds.min.y;
        const span = feet.getSize(point);
        this.scale.set(span.x / 2 + height * 0.12, 1, span.z / 2 + height * 0.09);
    }
}
