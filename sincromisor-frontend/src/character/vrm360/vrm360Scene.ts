import type { VideoTexture } from "three";
import {
    CanvasTexture,
    CircleGeometry,
    DoubleSide,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    SphereGeometry,
    SRGBColorSpace,
} from "three";
import { installLookingGlassBaseLayerSelector } from "../lookingGlass/lookingGlassXrBaseLayer";
import { LookingGlassXRController } from "../lookingGlass/lookingGlassXrController";
import { VRMScene, type VRMSceneOptions } from "../scene/vrmScene";
import { SphereVideo } from "./sphereVideo";

export class VRM360Scene extends VRMScene {
    private readonly sphereVideo: SphereVideo;
    private readonly lightSphere: Mesh;
    private lookingGlassXRController?: LookingGlassXRController;
    private lookingGlassStartButtonRequested = false;
    private releaseStateRecovery?: () => void;
    /* 動画球の高さをだいたい身長 + カメラの高さ(1.9m)ぐらいに合わせる */
    private readonly videoPositionY: number = 1.9;

    constructor(options: VRMSceneOptions) {
        super(options);
        // 360 背景動画 + floor/light 補助を追加して、通常 VRMScene から 360 向け構成へ拡張する。
        this.sphereVideo = new SphereVideo(this.getVideoId());
        this.createWorldSphere(this.sphereVideo.videoTexture);
        this.createFlatFloor();
        this.lightSphere = this.createLightSphere();
        this.releaseStateRecovery = this.bindLookingGlassStateRecovery();
    }

    protected override onRendererReady(renderer: NonNullable<VRM360Scene["renderer"]>): void {
        renderer.shadowMap.enabled = true;
        renderer.outputColorSpace = SRGBColorSpace;
        if (renderer.isWebGPURenderer) {
            installLookingGlassBaseLayerSelector(renderer.xr);
        }
        if (this.lookingGlassStartButtonRequested) {
            this.attachLookingGlassController(renderer);
        }
    }

    // Looking Glass WebXR の start/stop を受けるコントローラを初期化する。
    enableLookingGlassStartButton(): void {
        this.lookingGlassStartButtonRequested = true;
        if (!this.renderer) return;
        this.attachLookingGlassController(this.renderer);
    }

    private attachLookingGlassController(renderer: NonNullable<VRM360Scene["renderer"]>): void {
        if (this.lookingGlassXRController) return;
        // Control Panel / (互換) Debug Console の start/stop 導線で使う LG controller を 1 回だけ生成する。
        this.lookingGlassXRController = new LookingGlassXRController(renderer);
        this.lookingGlassXRController.attachToStartButton();
    }

    protected override async onBeforeRendererTeardown(): Promise<void> {
        const controller = this.lookingGlassXRController;
        if (!controller) return;
        await controller.stopAndVerifyEnded();
        this.lookingGlassXRController = undefined;
        controller.dispose();
    }

    protected override onDispose(): void {
        this.releaseStateRecovery?.();
        this.releaseStateRecovery = undefined;
        this.lookingGlassXRController?.dispose();
        this.lookingGlassXRController = undefined;
        this.sphereVideo.dispose();
    }

    private bindLookingGlassStateRecovery(): () => void {
        const listener = (event: WindowEventMap["sincro:looking-glass-state"]) => {
            const detail = event.detail;
            if (!detail) return;
            if (detail.state === "recovering" || detail.state === "idle") {
                this.refreshCameraInteractionBindings();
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

    /*  URLのvideo_idパラメーターから、閲覧する動画のIDを得る。
        video_idの形式はfile/VIDEONAMEまたはlive/VIDEONAME。利用できる文字列はa-zA-Z0-9_/で、最大64文字。
        パラメーターが無い場合は、'file/default'を返す。 */
    private getVideoId(): string {
        const urlParams: URLSearchParams = new URLSearchParams(window.location.search);
        const regex: RegExp = /^(file|live)\/[a-zA-Z0-9_]{1,64}$/;
        const video_id = urlParams.get("video_id") ?? "file/default";

        if (regex.test(video_id)) {
            return video_id;
        } else {
            return "file/default";
        }
    }

    private createWorldSphere(videoTexture: VideoTexture): void {
        const geometry: SphereGeometry = new SphereGeometry(10, 32, 32);
        geometry.scale(-1, 1, 1);
        const material: MeshBasicMaterial = new MeshBasicMaterial({ map: videoTexture });
        /* AOマップ(環境光)を無視 */
        material.aoMapIntensity = 0;
        /* 霧の効果を無効化 */
        material.fog = false;
        /* ライトマップを無効化 */
        material.lightMapIntensity = 0;
        /* 反射マップを無効化 */
        material.reflectivity = 0;
        const sphere: Mesh = new Mesh(geometry, material);
        // 動画球の中心をキャラクター頭部付近に寄せ、360映像の地平線と破綻しにくい位置にする。
        sphere.position.y = this.videoPositionY;
        /*
            カメラの前方がキャラクターの後ろに来るようにする
            (ライトの位置も同様に動かす必要あり)
         */
        // sphere.rotation.y = MathUtils.degToRad(-90);
        this.scene.add(sphere);
    }

    private createLightSphere(): Mesh {
        const geometry: SphereGeometry = new SphereGeometry(0.5, 16, 16);
        geometry.scale(-1, 1, 1);
        const material: MeshBasicMaterial = new MeshBasicMaterial({ color: 0xffffff });
        const sphere: Mesh = new Mesh(geometry, material);
        sphere.position.y = 1;
        this.scene.add(sphere);
        return sphere;
    }

    /* 中央部分から外周にかけて、グラデーションで色が薄くなっていく円形の床を用意する。 */
    private createFlatFloor(): void {
        const geometry: CircleGeometry = new CircleGeometry(10, 32);
        geometry.rotateX(-Math.PI / 2);

        const size: number = 256;
        const canvas: HTMLCanvasElement = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (ctx === null) {
            throw new Error("Failed to get 2d context");
        }

        const gradient: CanvasGradient = ctx.createRadialGradient(
            size / 2,
            size / 2,
            0,
            size / 2,
            size / 2,
            size / 2,
        );
        gradient.addColorStop(0, "rgba(63,63,63,1)");
        gradient.addColorStop(0.8, "rgba(63,63,63,0.8)");
        gradient.addColorStop(1, "rgba(63,63,63,0)");
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, size, size);

        const texture: CanvasTexture = new CanvasTexture(canvas);
        const material: MeshStandardMaterial = new MeshStandardMaterial({
            map: texture,
            transparent: true,
            side: DoubleSide,
            roughness: 0.8,
            metalness: 0.2,
        });
        const floor: Mesh = new Mesh(geometry, material);
        floor.position.y = 0; // キャラクターの位置に合わせる
        floor.receiveShadow = true;
        this.scene.add(floor);
    }

    protected override shouldPauseWhenCharacterHidden(): boolean {
        // 360度動画と簡易照明はキャラクター非表示時も継続更新する。
        return false;
    }

    protected override updateScene(): void {
        // 360映像の動画フレームが変化したときだけ簡易ライトを更新し、描画頻度による過剰平滑化を防ぐ。
        const lighting = this.sphereVideo.getLightingUpdate();
        if (!lighting.changed) return;
        this.vrmLight.setPotision(lighting.position);
        this.vrmLight.setIntensity(lighting.intensity);
        this.lightSphere.position.set(this.vrmLight.posX, this.vrmLight.posY, this.vrmLight.posZ);
    }
}
