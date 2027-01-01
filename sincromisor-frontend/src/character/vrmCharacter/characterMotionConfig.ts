import { MathUtils } from "three";

export type CharacterMotionTuning = {
    motionScale: number;
    eyeTrackingScale: number;
};

export const DEFAULT_CHARACTER_MOTION_TUNING: CharacterMotionTuning = {
    motionScale: 0.72,
    eyeTrackingScale: 0.68,
};

/**
 * 追跡入力がない場合に使う腕の正規化ローカル Euler 姿勢（XYZ、radian）。
 *
 * 旧来の直接書き込み処理と full composer の代替処理が同じ待機姿勢を使うための正本である。
 * 上腕を下ろさない値へ変えると、カメラ停止中のキャラクターが VRM の T ポーズへ戻る。
 */
export const CHARACTER_ARM_REST_POSE = {
    left: {
        upperArm: { x: MathUtils.degToRad(5), y: 0, z: MathUtils.degToRad(-75) },
        lowerArm: { x: 0, y: MathUtils.degToRad(-15), z: MathUtils.degToRad(5) },
        hand: { x: 0, y: 0, z: -0.2 },
    },
    right: {
        upperArm: { x: MathUtils.degToRad(5), y: 0, z: MathUtils.degToRad(75) },
        lowerArm: { x: 0, y: MathUtils.degToRad(15), z: MathUtils.degToRad(-5) },
        hand: { x: 0, y: 0, z: 0.2 },
    },
} as const;

// キャラクターの常時 idle motion 調整値。
// 各 controller が performance.now() を直接参照すると周期調整が散らばるため、時間係数と振幅をここに集約する。
export const CHARACTER_IDLE_MOTION_CONFIG = {
    breath: {
        periodSeconds: 4.2,
        spinePitchRad: MathUtils.degToRad(0.7),
        chestPitchRad: MathUtils.degToRad(1.1),
        upperChestPitchRad: MathUtils.degToRad(1.4),
        chestRollRad: MathUtils.degToRad(0.25),
        shoulderLiftRad: MathUtils.degToRad(0.8),
        shoulderRollRad: MathUtils.degToRad(0.35),
        // spine → chest → upperChest → 肩の順で呼吸が波及するよう遅延秒数を設定する。
        chestPhaseDelaySeconds: 0.18,
        upperChestPhaseDelaySeconds: 0.34,
        shoulderPhaseDelaySeconds: 0.46,
        timingJitterSeconds: 0.32,
        depthJitterRatio: 0.18,
    },
    balance: {
        sidePeriodSeconds: 9.5,
        spineYawRad: MathUtils.degToRad(0.35),
        sideRollRad: MathUtils.degToRad(0.32),
        sideNoiseFrequencyHz: 0.11,
    },
    listening: {
        attackSeconds: 0.35,
        releaseSeconds: 0.65,
        // 画面端の相手へ向くときの体幹全体の最大角。
        turnYawRad: MathUtils.degToRad(12),
        spineLeanRad: MathUtils.degToRad(1.4),
        chestLeanRad: MathUtils.degToRad(1.9),
        upperChestLeanRad: MathUtils.degToRad(1.2),
        nodDelayMs: 220,
        nodDurationSeconds: 0.62,
        nodCooldownMs: 2400,
        nodMinimumSpeechMs: 900,
        nodSpinePitchRad: MathUtils.degToRad(0.8),
        nodChestPitchRad: MathUtils.degToRad(1.6),
        // うなずき開始直後にごく小さな上向き予備動作を挟み、素早く頂点へ達した後に緩やかに戻す。
        nodAnticipationEndPhase: 0.16,
        nodAnticipationDepth: 0.14,
        nodPeakPhase: 0.42,
        envelopeRmsCeiling: 0.08,
        envelopePeakCeiling: 0.22,
    },
    aiSpeaking: {
        attackSeconds: 0.24,
        releaseSeconds: 0.82,
        beatDurationSeconds: 0.58,
        postureBlendScale: 0.58,
        spineLeanRad: MathUtils.degToRad(0.55),
        chestOpenRad: MathUtils.degToRad(0.78),
        chestPitchRad: MathUtils.degToRad(0.72),
        upperChestPitchRad: MathUtils.degToRad(1.0),
        upperChestRollRad: MathUtils.degToRad(0.3),
        shoulderOpenRad: MathUtils.degToRad(0.65),
        shoulderBeatRad: MathUtils.degToRad(0.38),
        spineBeatYawRad: MathUtils.degToRad(0.28),
        chestBeatPitchRad: MathUtils.degToRad(0.36),
    },
    arms: {
        swayPeriodSeconds: 5.8,
        elbowPeriodSeconds: 7.1,
        wristPeriodSeconds: 6.4,
        upperArmSwayRad: MathUtils.degToRad(0.55),
        lowerArmSwayRad: MathUtils.degToRad(0.45),
        wristSwayRad: MathUtils.degToRad(0.5),
        thumbSwayRad: MathUtils.degToRad(0.25),
        // 肩の呼吸遅延に続けて上腕 → 前腕 → 手首へ待機揺れを波及させる遅延秒数。
        upperArmPhaseDelaySeconds: 0.14,
        lowerArmPhaseDelaySeconds: 0.18,
        handPhaseDelaySeconds: 0.16,
        noiseFrequencyHz: 0.19,
        speechGestureDurationSeconds: 0.62,
        speechLowerArmDurationSeconds: 0.66,
        speechHandDurationSeconds: 0.72,
        // 発話ビート開始直後に一瞬反対側へ引く予備動作と、素早く頂点へ達して余韻付きで戻る非対称位相。
        speechAnticipationEndPhase: 0.14,
        speechAnticipationDepth: 0.16,
        speechPeakPhase: 0.36,
        speechTorsoDelaySeconds: 0.02,
        speechLowerArmDelaySeconds: 0.08,
        speechHandDelaySeconds: 0.16,
        speechUpperArmLiftRad: MathUtils.degToRad(1.8),
        speechUpperArmOpenRad: MathUtils.degToRad(1.45),
        speechLowerArmFlexRad: MathUtils.degToRad(1.7),
        speechLowerArmArcPitchRatio: 0.35,
        speechWristRollRad: MathUtils.degToRad(1.35),
        speechHandArcPitchRatio: 0.25,
    },
    legs: {
        swayPeriodSeconds: 6.8,
        kneeSwayRad: MathUtils.degToRad(0.15),
        footSwayRad: MathUtils.degToRad(0.12),
        hipSwayRad: MathUtils.degToRad(0.28),
        noiseFrequencyHz: 0.14,
    },
    hips: {
        breathBounceMeters: 0.0022,
        swayBounceMeters: 0.0012,
        nodBounceMeters: 0.0024,
        // 腰位置の基準破綻や足元の浮き沈みを防ぐ安全クランプ上限（±12mm）。
        maxBounceOffsetMeters: 0.012,
    },
} as const;

export function sineWave(elapsedSeconds: number, periodSeconds: number, phaseRad = 0): number {
    return Math.sin((elapsedSeconds / periodSeconds) * Math.PI * 2 + phaseRad);
}
