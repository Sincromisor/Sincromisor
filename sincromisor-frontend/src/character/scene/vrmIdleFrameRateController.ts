import type { CharacterBehaviorSnapshot } from "../behavior/characterBehaviorTypes";

/** 視覚的な変化が無い状態がこの時間（ms）続いたら待機フレームレートへ落とす。 */
export const DEFAULT_IDLE_FPS_GRACE_MS = 3000;

/** 静止待機時に適用する目標フレームレート（fps）。呼吸・まばたきを止めず GPU 描画回数を抑える。 */
export const DEFAULT_IDLE_THROTTLED_FPS = 15;

/**
 * カメラ位置・姿勢の変化検知しきい値。浮動小数点誤差で静止判定が解除されるのを防ぎつつ、
 * OrbitControls の減衰終了間際の微細な移動でも 15fps へ落ちない下限に合わせる。
 */
const CAMERA_MOTION_EPSILON = 1e-5;
/**
 * 視線目標（正規化座標 -1〜1 相当）の変化検知しきい値。MediaPipe 顔検出の微小ジッターで
 * 省電力待機が妨げられない一方、明確な首・視線移動を 15fps へ落とさず追従できる値とする。
 */
const GAZE_MOTION_EPSILON = 0.015;

/** 静止判定に必要なカメラ姿勢の最小構造。 */
export type VrmIdleCameraPose = {
    position: { x: number; y: number; z: number };
    quaternion: { x: number; y: number; z: number; w: number };
};

/** キャラクターのライブ状態から抽出した静止判定用の軽量スナップショット。 */
export type VrmIdleBehaviorSample = {
    talkMode: string;
    interactionState: string;
    aiSpeaking: boolean;
    audioLipSyncSpeaking: boolean;
    userSpeaking: boolean;
    thinking: boolean;
    neutralTransition: boolean;
    faceMotionDetected: boolean;
    poseMotionDetected: boolean;
    gazeDetected: boolean;
    gazeTargetX: number;
    gazeTargetY: number;
    expressionCode?: number;
    beatId: number;
};

/** 1 フレーム分の可変フレームレート判定結果。 */
export type VrmIdleFrameRateDecision = {
    /** このフレームで `VrmFrameRateLimiter` へ渡すべき実効 FPS 上限。 */
    effectiveMaxFps: number | undefined;
    /** 静止待機による 15 fps 間引きが適用中か。`true` の間は品質自動降格の計測対象外にする。 */
    idleThrottled: boolean;
    /** 直前まで静止間引き中だったが、このフレームで活動復帰・除外遷移したか。 */
    exitedIdle: boolean;
};

/** `CharacterBehaviorSnapshot` を静止判定用の軽量構造へ射影する。 */
export function sampleCharacterBehaviorActivity(
    snapshot: CharacterBehaviorSnapshot,
): VrmIdleBehaviorSample {
    return {
        talkMode: snapshot.talkMode,
        interactionState: snapshot.state,
        aiSpeaking: snapshot.aiSpeech.isSpeaking,
        audioLipSyncSpeaking: Boolean(snapshot.audioLipSyncFrame?.speaking),
        userSpeaking: snapshot.vad.isSpeech,
        thinking: snapshot.state === "thinking",
        neutralTransition: snapshot.motionPolicy.neutralTransition,
        faceMotionDetected: snapshot.faceMotion.detected,
        poseMotionDetected: snapshot.poseMotion.detected,
        gazeDetected: snapshot.gaze.detected,
        gazeTargetX: snapshot.gaze.targetX,
        gazeTargetY: snapshot.gaze.targetY,
        expressionCode: snapshot.aiSpeech.expressionCode,
        beatId: snapshot.aiSpeech.beatId,
    };
}

/**
 * VRM 描画ループの静止待機を検知し、可変フレームレート上限を算出する状態機械。
 *
 * - 発話・リップシンク・表情変化・トラッキング・カメラ移動・利用者操作を検知したら即座に通常レートへ戻す。
 * - OBS 固定・XR 提示・Looking Glass 等の除外条件では常にバイパスする。
 * - 外部イベント通知は `pendingExternalActivity` フラグで取り込むため、rAF 時計と `performance.now()` の
 *   時刻源差や単体試験の仮想クロックでも決定的に動作する。
 */
export class VrmIdleFrameRateController {
    private readonly idleGraceMs: number;
    private readonly idleFps: number;
    private lastActivityAtMs?: number;
    private pendingExternalActivity = false;
    private idleThrottled = false;
    /** 毎フレーム配列を確保しないよう、初回観測時に一度だけ確保する 7 要素のカメラ姿勢キャッシュ。 */
    private lastCamPose?: Float64Array;

    private hasBehaviorSample = false;
    private lastTalkMode = "";
    private lastInteractionState = "";
    private lastExpressionCode?: number;
    private lastBeatId = 0;
    private lastGazeDetected = false;
    private lastGazeX = 0;
    private lastGazeY = 0;

    constructor(options?: { idleGraceMs?: number; idleFps?: number }) {
        this.idleGraceMs = options?.idleGraceMs ?? DEFAULT_IDLE_FPS_GRACE_MS;
        this.idleFps = options?.idleFps ?? DEFAULT_IDLE_THROTTLED_FPS;
    }

    /** ポインター操作・表示復帰・モデル/シーン/品質変更などの外部活動を記録し、次フレームで即時復帰させる。 */
    markActive(): void {
        this.pendingExternalActivity = true;
    }

    /** 現在静止待機による間引き状態にあるかを返す。 */
    isIdleThrottled(): boolean {
        return this.idleThrottled;
    }

    /** 現在フレームの活動有無と除外条件を評価し、実効 FPS 上限と遷移フラグを返す。 */
    evaluate(params: {
        nowMs: number;
        baseTargetMaxFps: number | undefined;
        bypass: boolean;
        camera?: Partial<VrmIdleCameraPose>;
        behavior?: VrmIdleBehaviorSample;
    }): VrmIdleFrameRateDecision {
        const { nowMs, baseTargetMaxFps, bypass, camera, behavior } = params;
        if (!Number.isFinite(nowMs)) {
            return { effectiveMaxFps: baseTargetMaxFps, idleThrottled: false, exitedIdle: false };
        }
        // カメラ・行動の前回値はバイパス中も更新し、除外終了直後に古い差分で誤検知しないようにする。
        const cameraMoved = this.observeCamera(camera);
        const behaviorActive = this.observeBehavior(behavior);
        const externalActive = this.pendingExternalActivity;
        this.pendingExternalActivity = false;

        if (bypass) {
            const exitedIdle = this.idleThrottled;
            this.idleThrottled = false;
            this.lastActivityAtMs = nowMs;
            return { effectiveMaxFps: baseTargetMaxFps, idleThrottled: false, exitedIdle };
        }

        const isFirstSample = this.lastActivityAtMs === undefined;
        if (isFirstSample || nowMs < (this.lastActivityAtMs ?? nowMs)) {
            this.lastActivityAtMs = nowMs;
        }
        if (isFirstSample || externalActive || cameraMoved || behaviorActive) {
            this.lastActivityAtMs = nowMs;
            const exitedIdle = this.idleThrottled;
            this.idleThrottled = false;
            return { effectiveMaxFps: baseTargetMaxFps, idleThrottled: false, exitedIdle };
        }

        const elapsedIdleMs = nowMs - (this.lastActivityAtMs ?? nowMs);
        if (elapsedIdleMs >= this.idleGraceMs) {
            const effectiveMaxFps =
                baseTargetMaxFps === undefined
                    ? this.idleFps
                    : Math.min(baseTargetMaxFps, this.idleFps);
            const idleThrottled =
                baseTargetMaxFps === undefined || effectiveMaxFps < baseTargetMaxFps;
            this.idleThrottled = idleThrottled;
            return { effectiveMaxFps, idleThrottled, exitedIdle: false };
        }

        const exitedIdle = this.idleThrottled;
        this.idleThrottled = false;
        return { effectiveMaxFps: baseTargetMaxFps, idleThrottled: false, exitedIdle };
    }

    private observeCamera(camera?: Partial<VrmIdleCameraPose>): boolean {
        const pos = camera?.position;
        const quat = camera?.quaternion;
        if (!pos || !quat) return false;
        const { x: px, y: py, z: pz } = pos;
        const { x: qx, y: qy, z: qz, w: qw } = quat;
        if (
            !(
                Number.isFinite(px) &&
                Number.isFinite(py) &&
                Number.isFinite(pz) &&
                Number.isFinite(qx) &&
                Number.isFinite(qy) &&
                Number.isFinite(qz) &&
                Number.isFinite(qw)
            )
        ) {
            return false;
        }
        if (!this.lastCamPose) {
            this.lastCamPose = new Float64Array([px, py, pz, qx, qy, qz, qw]);
            return false;
        }
        const prev = this.lastCamPose;
        const moved =
            Math.abs(px - prev[0]) > CAMERA_MOTION_EPSILON ||
            Math.abs(py - prev[1]) > CAMERA_MOTION_EPSILON ||
            Math.abs(pz - prev[2]) > CAMERA_MOTION_EPSILON ||
            Math.abs(qx - prev[3]) > CAMERA_MOTION_EPSILON ||
            Math.abs(qy - prev[4]) > CAMERA_MOTION_EPSILON ||
            Math.abs(qz - prev[5]) > CAMERA_MOTION_EPSILON ||
            Math.abs(qw - prev[6]) > CAMERA_MOTION_EPSILON;
        if (moved) {
            prev[0] = px;
            prev[1] = py;
            prev[2] = pz;
            prev[3] = qx;
            prev[4] = qy;
            prev[5] = qz;
            prev[6] = qw;
        }
        return moved;
    }

    private observeBehavior(sample?: VrmIdleBehaviorSample): boolean {
        if (!sample) return false;
        const continuousActive =
            sample.aiSpeaking ||
            sample.audioLipSyncSpeaking ||
            sample.userSpeaking ||
            sample.thinking ||
            sample.neutralTransition ||
            sample.faceMotionDetected ||
            sample.poseMotionDetected;

        const gazeMoved =
            sample.gazeDetected &&
            this.lastGazeDetected &&
            (Math.abs(sample.gazeTargetX - this.lastGazeX) > GAZE_MOTION_EPSILON ||
                Math.abs(sample.gazeTargetY - this.lastGazeY) > GAZE_MOTION_EPSILON);
        let changed = false;
        if (!this.hasBehaviorSample) {
            this.hasBehaviorSample = true;
            if (sample.gazeDetected) {
                this.lastGazeX = sample.gazeTargetX;
                this.lastGazeY = sample.gazeTargetY;
            }
        } else if (
            sample.talkMode !== this.lastTalkMode ||
            sample.interactionState !== this.lastInteractionState ||
            sample.expressionCode !== this.lastExpressionCode ||
            sample.beatId !== this.lastBeatId ||
            sample.gazeDetected !== this.lastGazeDetected ||
            gazeMoved
        ) {
            changed = true;
            // 緩やかな首・視線移動でも累積差分で検知できるよう、基準座標は変化検知時と再検出時だけ更新する。
            if (sample.gazeDetected) {
                this.lastGazeX = sample.gazeTargetX;
                this.lastGazeY = sample.gazeTargetY;
            }
        }
        this.lastTalkMode = sample.talkMode;
        this.lastInteractionState = sample.interactionState;
        this.lastExpressionCode = sample.expressionCode;
        this.lastBeatId = sample.beatId;
        this.lastGazeDetected = sample.gazeDetected;
        return continuousActive || changed;
    }
}

/**
 * キャラクター操作レイヤー上のカメラ操作系イベントを passive 購読し、活動検知へ接続する。
 * 単なるマウスホバー（`buttons === 0` の mouse `pointermove`）では復帰させず待機省電力性を保つ。
 */
export function attachIdleActivityListeners(
    target: Pick<EventTarget, "addEventListener" | "removeEventListener"> | undefined,
    onActivity: () => void,
): () => void {
    if (!target || typeof target.addEventListener !== "function") {
        return () => {};
    }
    const handlePointerMove = (event: Event) => {
        if (isIdleMouseHoverMove(event)) return;
        onActivity();
    };
    const passive: AddEventListenerOptions = { passive: true };
    target.addEventListener("pointerdown", onActivity, passive);
    target.addEventListener("pointermove", handlePointerMove, passive);
    target.addEventListener("wheel", onActivity, passive);
    target.addEventListener("touchstart", onActivity, passive);
    target.addEventListener("touchmove", onActivity, passive);
    return () => {
        target.removeEventListener("pointerdown", onActivity);
        target.removeEventListener("pointermove", handlePointerMove);
        target.removeEventListener("wheel", onActivity);
        target.removeEventListener("touchstart", onActivity);
        target.removeEventListener("touchmove", onActivity);
    };
}

function isIdleMouseHoverMove(event: Event): boolean {
    return (
        "pointerType" in event &&
        "buttons" in event &&
        event.pointerType === "mouse" &&
        event.buttons === 0
    );
}
