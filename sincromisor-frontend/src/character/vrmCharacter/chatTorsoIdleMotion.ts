/**
 * 通常会話（`chat`）モードの体幹・肩の有機的な待機揺れと位相差伝播を計算する純粋モジュール。
 *
 * 基本の呼吸周期に 1D fBm ノイズのタイミング・深さ揺らぎを重ね、
 * `spine` → `chest` → `upperChest` → `leftShoulder`/`rightShoulder` へ遅延付きで伝播させる。
 * 同じノイズ状態を `hips` Y 軸マイクロバウンスおよび脚の重心揺らぎからも参照して連動性を保つ。
 */
import type { MinimalAvatarMotionProfile } from "../avatarProfile/minimalAvatarMotionProfile";
import type { ListeningPosture } from "../behavior/chatListeningPosture";
import { CHARACTER_IDLE_MOTION_CONFIG, sineWave } from "./characterMotionConfig";
import type { ChatSpeechMotionSample } from "./chatSpeechMotionState";
import { sampleMotionNoise } from "./organicMotionNoise";

type TorsoDistribution = MinimalAvatarMotionProfile["torso"]["distribution"];
type EulerOffset = { x: number; y: number; z: number };

/** 呼吸の主波形・副次ロール波形・左右重心揺れのサンプル値。 */
export type OrganicBreathSample = {
    breathWave: number;
    secondaryWave: number;
    sideWave: number;
};

/** `chat` モードの代替姿勢層に適用する体幹・肩のローカル回転オフセット（ラジアン）。 */
export type ChatTorsoOffsets = {
    spine: EulerOffset;
    chest: EulerOffset;
    upperChest: EulerOffset;
    leftShoulder: EulerOffset;
    rightShoulder: EulerOffset;
};

const BREATH_TIMING_CHANNEL = 11;
const BREATH_DEPTH_CHANNEL = 23;
const SIDE_SWAY_CHANNEL = 37;
const BREATH_TIMING_NOISE_HZ = 0.17;
const BREATH_DEPTH_NOISE_HZ = 0.13;

/**
 * 指定時刻における有機的な呼吸波・副次波・左右重心揺れをサンプルする。
 *
 * 呼吸は基本周期（`breath.periodSeconds`）を保ったまま位相と深さをノイズで揺らし、
 * 左右重心揺れ（`sideWave`）は低周波 fBm を主成分として固定周期の反復を避ける。
 */
export function sampleOrganicBreathState(elapsedSeconds: number): OrganicBreathSample {
    const breath = CHARACTER_IDLE_MOTION_CONFIG.breath;
    const balance = CHARACTER_IDLE_MOTION_CONFIG.balance;
    const timingNoise = sampleMotionNoise(
        elapsedSeconds,
        BREATH_TIMING_NOISE_HZ,
        BREATH_TIMING_CHANNEL,
        2,
    );
    const depthNoise = sampleMotionNoise(
        elapsedSeconds,
        BREATH_DEPTH_NOISE_HZ,
        BREATH_DEPTH_CHANNEL,
        2,
    );
    const jitteredTime = elapsedSeconds + timingNoise * breath.timingJitterSeconds;
    const amplitude = 1 + depthNoise * breath.depthJitterRatio;
    const breathWave = sineWave(jitteredTime, breath.periodSeconds) * amplitude;
    const secondaryWave = sineWave(jitteredTime, breath.periodSeconds, Math.PI / 4) * amplitude;

    const sideNoise = sampleMotionNoise(
        elapsedSeconds,
        balance.sideNoiseFrequencyHz,
        SIDE_SWAY_CHANNEL,
        3,
    );
    const sideDrift = sineWave(elapsedSeconds, balance.sidePeriodSeconds) * 0.15;
    const sideWave = Math.max(-1, Math.min(1, sideNoise * 0.85 + sideDrift));

    return { breathWave, secondaryWave, sideWave };
}

/**
 * 通常会話の代替姿勢へ重ねる体幹・肩の正規化ローカル回転を返す。
 *
 * 呼吸と重心揺れを `spine` から肩へ向けて遅延サンプリングしつつ、
 * 体幹3ボーンへの配分（`distribution`）を掛けて欠損ボーンフォールバック（配分 `0`）を維持する。
 */
export function chatTorsoOffsets(
    elapsedSeconds: number,
    motionScale: number,
    distribution: TorsoDistribution,
    posture?: ListeningPosture,
    speech?: ChatSpeechMotionSample,
): ChatTorsoOffsets {
    const breath = CHARACTER_IDLE_MOTION_CONFIG.breath;
    const listening = posture?.listening ?? 0;
    const nod = posture?.nod ?? 0;
    const listeningYaw = posture?.yaw ?? 0;

    // 下位ボーン（spine）から上位ボーン・肩へ向かって段階的に遅延させた時刻で波形を評価する。
    const spineSample = sampleOrganicBreathState(elapsedSeconds);
    const chestSample = sampleOrganicBreathState(elapsedSeconds - breath.chestPhaseDelaySeconds);
    const upperChestSample = sampleOrganicBreathState(
        elapsedSeconds - breath.upperChestPhaseDelaySeconds,
    );
    const shoulderSample = sampleOrganicBreathState(
        elapsedSeconds - breath.shoulderPhaseDelaySeconds,
    );

    return {
        spine: distributeTorsoOffset(
            spineSample,
            distribution.spine,
            motionScale,
            listening,
            nod,
            listeningYaw,
            speech,
        ),
        chest: distributeTorsoOffset(
            chestSample,
            distribution.chest,
            motionScale,
            listening,
            nod,
            listeningYaw,
            speech,
        ),
        upperChest: distributeTorsoOffset(
            upperChestSample,
            distribution.upperChest,
            motionScale,
            listening,
            nod,
            listeningYaw,
            speech,
        ),
        leftShoulder: shoulderOffset("left", shoulderSample, motionScale, listening, speech),
        rightShoulder: shoulderOffset("right", shoulderSample, motionScale, listening, speech),
    };
}

/**
 * `chat` モード時に呼吸・重心揺れ・うなずきへ連動する `hips` の微細な Y 軸オフセット（メートル）を返す。
 *
 * 戻り値は安全上限（`±hips.maxBounceOffsetMeters`）に制限し、`motionScale === 0` では必ず `0` になる。
 */
export function computeChatHipsBounceY(
    elapsedSeconds: number,
    motionScale: number,
    nod = 0,
): number {
    if (!Number.isFinite(motionScale) || motionScale === 0) {
        return 0;
    }
    const hips = CHARACTER_IDLE_MOTION_CONFIG.hips;
    const safeNod = Number.isFinite(nod) ? nod : 0;
    const sample = sampleOrganicBreathState(elapsedSeconds);
    const breathLift = sample.breathWave * hips.breathBounceMeters;
    // 左右重心移動の中央付近でわずかに浮き、両端へ体重が乗ると沈む挙動にする。
    const swayDip = (0.5 - Math.abs(sample.sideWave)) * hips.swayBounceMeters;
    const nodDip = -safeNod * hips.nodBounceMeters;
    const raw = (breathLift + swayDip + nodDip) * motionScale;
    const maxOffset = hips.maxBounceOffsetMeters;
    return Math.max(-maxOffset, Math.min(maxOffset, raw));
}

function distributeTorsoOffset(
    sample: OrganicBreathSample,
    ratio: number,
    motionScale: number,
    listening: number,
    nod: number,
    listeningYaw: number,
    speech?: ChatSpeechMotionSample,
): EulerOffset {
    const breath = CHARACTER_IDLE_MOTION_CONFIG.breath;
    const balance = CHARACTER_IDLE_MOTION_CONFIG.balance;
    const listen = CHARACTER_IDLE_MOTION_CONFIG.listening;
    const aiSpeakingConfig = CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking;
    const aiSpeaking = speech?.aiSpeaking ?? 0;
    const aiGesture = speech?.aiGesture ?? 0;
    const beatDirection = speech?.aiSpeechBeatDirection ?? 1;
    const expr = speech?.torsoExpression;

    // 正規化した体幹の正の X 回転で上体を正面の相手側へ傾ける。
    const totalBreathPitch =
        breath.spinePitchRad + breath.chestPitchRad + breath.upperChestPitchRad;
    const totalListenPitch =
        listening * (listen.spineLeanRad + listen.chestLeanRad + listen.upperChestLeanRad);
    const totalNodPitch = nod * (listen.nodSpinePitchRad + listen.nodChestPitchRad * 1.55);
    const totalSpeechPitch = expr
        ? aiSpeaking * (expr.spinePitchRad + expr.chestPitchRad + expr.upperChestPitchRad) -
          aiGesture * aiSpeakingConfig.chestBeatPitchRad * 1.65
        : 0;
    const pitch =
        (-sample.breathWave * totalBreathPitch +
            totalListenPitch +
            totalNodPitch +
            totalSpeechPitch) *
        motionScale;

    const speechYaw = aiGesture * beatDirection * aiSpeakingConfig.spineBeatYawRad;
    const yaw = (listeningYaw + sample.sideWave * balance.spineYawRad + speechYaw) * motionScale;
    const speechRoll = expr ? aiSpeaking * expr.upperChestRollRad : 0;
    // 胸と上部胸の既存ロール差（1 - 0.65 = 0.35）を残しつつ、重心ノイズと発話姿勢のロールを重ねる。
    const roll =
        (sample.secondaryWave * breath.chestRollRad * 0.35 +
            sample.sideWave * balance.sideRollRad +
            speechRoll) *
        motionScale;

    return {
        x: normalizeZero(pitch * ratio),
        y: normalizeZero(yaw * ratio),
        z: normalizeZero(roll * ratio),
    };
}

function shoulderOffset(
    side: "left" | "right",
    sample: OrganicBreathSample,
    motionScale: number,
    listening: number,
    speech?: ChatSpeechMotionSample,
): EulerOffset {
    const breath = CHARACTER_IDLE_MOTION_CONFIG.breath;
    const aiSpeakingConfig = CHARACTER_IDLE_MOTION_CONFIG.aiSpeaking;
    const aiSpeaking = speech?.aiSpeaking ?? 0;
    const aiGesture = speech?.aiGesture ?? 0;
    const expr = speech?.torsoExpression;
    const shoulderQuieting = 1 - listening * 0.35;
    const speechQuieting = expr ? 1 - aiSpeaking * expr.idleQuieting : 1;
    const liftSign = side === "left" ? -1 : 1;
    const speechOpen = expr ? aiSpeaking * expr.shoulderOpenRad : 0;
    const speechBeat = aiGesture * aiSpeakingConfig.shoulderBeatRad;
    return {
        x: 0,
        y: 0,
        z: normalizeZero(
            (liftSign * sample.breathWave * breath.shoulderLiftRad * shoulderQuieting +
                sample.secondaryWave * breath.shoulderRollRad * shoulderQuieting * speechQuieting +
                liftSign * (speechOpen + speechBeat)) *
                motionScale,
        ),
    };
}

function normalizeZero(value: number): number {
    return value === 0 ? 0 : value;
}
