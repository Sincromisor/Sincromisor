import {
    CircleGeometry,
    DoubleSide,
    Mesh,
    MeshStandardMaterial,
    PlaneGeometry,
    RepeatWrapping,
    SRGBColorSpace,
    TextureLoader,
    Vector3,
} from "three";
import { VRMScene, type VRMSceneOptions } from "../scene/vrmScene";
import { installLookingGlassBaseLayerSelector } from "./lookingGlassXrBaseLayer";
import { LookingGlassXRController } from "./lookingGlassXrController";

/** 専用画面の床と、Looking Glass出力中に人物の奥行きを示す背景を管理する。 */
export class LookingGlassVRMScene extends VRMScene {
    private readonly backdrop = new Mesh(
        new PlaneGeometry(6, 4),
        new MeshStandardMaterial({ color: 0xc4def6, roughness: 0.9, metalness: 0.05 }),
    );
    private readonly previewLightPosition = this.vrmLight.light.position.clone();
    private lookingGlassXRController?: LookingGlassXRController;
    private lookingGlassStartButtonRequested = false;
    private releaseStateRecovery?: () => void;
    private static readonly CAMERA_PITCH_COMPENSATION_DEG = -25;
    // 縦長 LKG 表示向けに、通常 preview も少し引いて下寄りの構図にする。
    private static readonly PREVIEW_CAMERA_TARGET = new Vector3(0, 0.95, 0);
    private static readonly PREVIEW_CAMERA_POSITION = new Vector3(0, 1.05, 2.2);

    constructor(options: VRMSceneOptions) {
        super(options);
        // 筐体の傾き補正は通常プレビューに限り、多視点出力は水平に始める。
        this.setCameraPitchCompensationDeg(LookingGlassVRMScene.CAMERA_PITCH_COMPENSATION_DEG);
        this.setCameraViewPose(
            LookingGlassVRMScene.PREVIEW_CAMERA_TARGET.clone(),
            LookingGlassVRMScene.PREVIEW_CAMERA_POSITION.clone(),
        );
        // 展示向けの床テクスチャを見せるため、開発用グリッドは LG ページでは非表示にする。
        this.setGridHelperVisible(false);
        this.createTexturedFloor();
        // 視点を動かしたときに人物と影の位置がずれるよう、壁を人物より奥に置く。
        this.backdrop.position.set(0, 0.8, -0.62);
        this.backdrop.receiveShadow = true;
        this.backdrop.visible = false;
        this.scene.add(this.backdrop);
        this.releaseStateRecovery = this.bindLookingGlassStateRecovery();
    }

    protected override onRendererReady(
        renderer: NonNullable<LookingGlassVRMScene["renderer"]>,
    ): void {
        // LG の WebXR 描画経路は vrm360 で使っていた renderer 設定に依存するケースがあるため互換設定を維持する。
        renderer.shadowMap.enabled = true;
        renderer.outputColorSpace = SRGBColorSpace;
        if (renderer.isWebGPURenderer) {
            installLookingGlassBaseLayerSelector(renderer.xr);
        }
        if (this.lookingGlassStartButtonRequested) {
            this.attachLookingGlassController(renderer);
        }
    }

    enableLookingGlassStartButton(): void {
        this.lookingGlassStartButtonRequested = true;
        if (!this.renderer) return;
        this.attachLookingGlassController(this.renderer);
    }

    private attachLookingGlassController(
        renderer: NonNullable<LookingGlassVRMScene["renderer"]>,
    ): void {
        if (this.lookingGlassXRController) return;
        this.lookingGlassXRController = new LookingGlassXRController(renderer);
        this.lookingGlassXRController.attachToStartButton();
    }

    protected override async onBeforeRendererTeardown(): Promise<void> {
        // デバイス喪失時は既存のXR制御へ終了を委譲し、終了確認後にのみ新プレビューへ移行する。
        const controller = this.lookingGlassXRController;
        if (!controller) return;
        await controller.stopAndVerifyEnded();
        this.lookingGlassXRController = undefined;
        controller.dispose();
    }

    protected override shouldPauseWhenCharacterHidden(): boolean {
        // Looking Glass ページは XR 出力とプレビューの視点操作を継続するため休止しない。
        return false;
    }

    protected override onDispose(): void {
        this.releaseStateRecovery?.();
        this.backdrop.removeFromParent();
        this.backdrop.geometry.dispose();
        this.backdrop.material.dispose();
        this.releaseStateRecovery = undefined;
        this.lookingGlassXRController?.dispose();
        this.lookingGlassXRController = undefined;
    }

    private createTexturedFloor(): void {
        // 展示用のテーブルクロス色に合わせた床テクスチャを LG ページだけに追加する。
        const geometry = new CircleGeometry(10, 64);
        geometry.rotateX(-Math.PI / 2);

        const texture = new TextureLoader().load("/characters/assets/floor.jpg");
        texture.colorSpace = SRGBColorSpace;
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        // 展示距離では 6x6 だと模様が大きく見えるため、繰り返し数を増やして密度を上げる。
        texture.repeat.set(14, 14);

        const material = new MeshStandardMaterial({
            map: texture,
            side: DoubleSide,
            roughness: 0.9,
            metalness: 0.05,
        });

        const floor = new Mesh(geometry, material);
        floor.position.y = 0;
        floor.receiveShadow = true;
        this.scene.add(floor);
    }

    private bindLookingGlassStateRecovery(): () => void {
        // LG セッション終了/再開後に OrbitControls の pointer 配線が不安定になるケースへの回復処理。
        const listener = (event: WindowEventMap["sincro:looking-glass-state"]) => {
            const detail = event.detail;
            if (!detail) {
                return;
            }
            if (detail.state === "active") {
                this.backdrop.visible = true;
                this.vrmLight.light.position.set(0.44, 0.2, 1).normalize();
            }
            if (
                detail.state === "idle" ||
                detail.state === "starting" ||
                detail.state === "recovering" ||
                detail.state === "active"
            ) {
                this.refreshCameraInteractionBindings();
            }
            if (detail.state === "recovering" || detail.state === "idle") {
                this.backdrop.visible = false;
                this.vrmLight.light.position.copy(this.previewLightPosition);
                // XR 終了直後は renderer/canvas のサイズが崩れることがあるため、次フレームで復元する。
                requestAnimationFrame(() => {
                    this.refreshRendererLayout();
                });
                requestAnimationFrame(() => {
                    this.refreshRendererLayout();
                });
            }
        };
        window.addEventListener("sincro:looking-glass-state", listener, { passive: true });
        return () => {
            window.removeEventListener("sincro:looking-glass-state", listener);
        };
    }
}
