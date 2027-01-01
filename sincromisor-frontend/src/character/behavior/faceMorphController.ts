import type { VRMExpressionManager } from "@pixiv/three-vrm";
import { MathUtils } from "three";
import type { SincroFaceRetargetFrame } from "../retargeting/sincroFaceRetargeter";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";
import {
    CHAT_SPRING_TIMING,
    type CriticalSpringTiming,
    computeSpeechVolumeGain,
    stepCriticalSpring,
    TRANSLATE_SPRING_TIMING,
} from "./faceMorphCurve";

type MouthPreset = "aa" | "ih" | "ou" | "ee" | "oh";
const VOWEL_PRESETS = new Map<string, MouthPreset>([
    ["A", "aa"],
    ["I", "ih"],
    ["U", "ou"],
    ["E", "ee"],
    ["O", "oh"],
] as const);

// telop_ch は20ms間隔で切り替わるため、モーラ終端のわずかな超過で閉じ始めてカタつかない猶予を置く。
const RELEASE_GRACE_MS = 32;

// 会話時は各表情を控えめに使う。ア・オは開きを残し、イ・ウは唇の形で区別する。
const CHAT_VOWEL_PEAK: Record<MouthPreset, number> = {
    aa: 0.72,
    ih: 0.55,
    ou: 0.55,
    ee: 0.62,
    oh: 0.68,
};

/**
 * カメラの顔追従と `telop_ch`・受信音声の母音情報から、VRM の口形を制御する。
 *
 * キャラクターの発話中は合成音声と同期する母音口形を優先し、母音未着時もカメラ口形へ戻さない。
 * 発話中と翻訳モードの各母音重みは非対称な臨界減衰スプリングで速度連続に追従させ、
 * 立ち上がりを明瞭に保ちながらモーラ境目や語尾・ノイズゲート切替のパタつきを防ぐ。
 * chat / sincro では発話していない間だけカメラ口形を適用する。translate では受信音声が口形を所有する。
 */
export class FaceMorphController {
    private readonly expressionManager: VRMExpressionManager;
    private readonly weights = new Map<MouthPreset, number>();
    private readonly velocities = new Map<MouthPreset, number>();
    private sessionGeneration = 0;
    private moraId?: number;
    private target?: MouthPreset;
    private sameVowelContinuation = false;
    private startMs = 0;
    private durationMs = 0;
    private lastNowMs?: number;

    /** 利用可能な標準母音表情を検出し、モデル差で欠けた口形を安全に無視できるようにする。 */
    constructor(expressionManager: VRMExpressionManager) {
        this.expressionManager = expressionManager;
        for (const preset of VOWEL_PRESETS.values()) {
            const expression = this.expressionManager.getExpression(preset) ?? undefined;
            if (expression !== undefined) {
                this.weights.set(preset, 0);
                this.velocities.set(preset, 0);
            }
        }
    }

    /**
     * 非表示による更新休止からの再開時に前回更新時刻とバネ速度を初期化する。
     * 現在の口形重みは維持し、休止時間分の大きな経過時間差で口形が一気に跳ぶのを防ぐ。
     */
    resetClock(): void {
        this.lastNowMs = undefined;
        this.resetVelocities();
    }

    /** キャラクター全体と同じ描画ループで、現在の優先入力に応じた口形を適用する。 */
    update(snapshot: CharacterBehaviorSnapshot, sincroFace?: SincroFaceRetargetFrame): void {
        const dtMs = this.advanceClock(snapshot.nowMs);
        // 翻訳は常時、シンクロは発話中だけ受信音声をカメラより優先する。
        if (
            snapshot.talkMode === "translate" ||
            (snapshot.audioLipSyncFrame &&
                (snapshot.talkMode === "chat" || snapshot.audioLipSyncFrame.speaking))
        ) {
            this.clearMoraState();
            const frame = snapshot.audioLipSyncFrame;
            for (const preset of this.weights.keys()) {
                const desired = frame?.speaking ? frame[preset] : 0;
                this.stepPresetToward(preset, desired, dtMs, TRANSLATE_SPRING_TIMING);
            }
            return;
        }
        const speech = snapshot.aiSpeech;
        if (this.sessionGeneration !== speech.sessionGeneration) {
            // 同じ描画フレームで次の発話が始まっても長音としてつなげない。重みと速度は維持する。
            this.sessionGeneration = speech.sessionGeneration;
            this.clearMoraState();
        }
        if (
            !snapshot.audioLipSyncFrame &&
            snapshot.motionPolicy.allowAiLipSync &&
            speech.isSpeaking &&
            speech.currentMoraId !== undefined
        ) {
            this.syncMoraState(speech, snapshot.nowMs);
            this.stepSpeechMouth(snapshot, dtMs);
            return;
        }

        this.clearMoraState();
        const camera = resolveCameraMouth(snapshot, sincroFace);
        if (camera !== undefined) {
            this.applyCameraMouth(camera);
            return;
        }

        // 発話終了後や母音未着時は0へ即時に落とさず、同じ追従カーブで滑らかに閉じる。
        for (const preset of this.weights.keys()) {
            this.stepPresetToward(preset, 0, dtMs, CHAT_SPRING_TIMING);
        }
    }

    private advanceClock(nowMs: number): number {
        const rawDtMs = this.lastNowMs === undefined ? 0 : nowMs - this.lastNowMs;
        if (rawDtMs < 0) {
            this.resetVelocities();
        }
        this.lastNowMs = nowMs;
        return Math.max(0, rawDtMs);
    }

    private syncMoraState(speech: CharacterBehaviorSnapshot["aiSpeech"], nowMs: number): void {
        const target = VOWEL_PRESETS.get(speech.currentVowel?.toUpperCase() ?? "");
        if (this.moraId === speech.currentMoraId && target === this.target) {
            return;
        }
        // 直前まで実際に開いていた同じ母音が続く長音では、境目の谷を浅くして上下の波打ちを抑える。
        const previousWeight = target ? (this.weights.get(target) ?? 0) : 0;
        this.sameVowelContinuation =
            target !== undefined && target === this.target && previousWeight > 0.1;
        this.target = target;
        this.moraId = speech.currentMoraId;
        this.startMs = nowMs;
        this.durationMs = Math.max(0, speech.currentLengthSeconds * 1000);
    }

    private clearMoraState(): void {
        this.moraId = undefined;
        this.target = undefined;
        this.sameVowelContinuation = false;
    }

    private applyCameraMouth(camera: SincroFaceRetargetFrame["expressions"]): void {
        this.resetVelocities();
        for (const preset of this.weights.keys()) {
            this.writeWeight(preset, MathUtils.clamp(camera[preset] ?? 0, 0, 1));
        }
    }

    /** 現在モーラの目標開き量を滑らかな曲線から求め、各母音重みを時間ベースで追従させる。 */
    private stepSpeechMouth(snapshot: CharacterBehaviorSnapshot, dtMs: number): void {
        const desiredTarget = this.computeDesiredTarget(snapshot);
        for (const preset of this.weights.keys()) {
            const desired = preset === this.target ? desiredTarget : 0;
            this.stepPresetToward(preset, desired, dtMs, CHAT_SPRING_TIMING);
        }
    }

    private computeDesiredTarget({
        nowMs,
        talkMode,
        aiSpeech,
        audioLipSyncFrame,
    }: CharacterBehaviorSnapshot): number {
        if (this.target === undefined) {
            return 0;
        }
        const elapsed = Math.max(0, nowMs - this.startMs);
        const deadlineMs = aiSpeech.currentMoraDeadlineMs;
        const expired =
            deadlineMs !== undefined
                ? nowMs > deadlineMs + RELEASE_GRACE_MS
                : elapsed > this.durationMs + RELEASE_GRACE_MS;
        if (expired) {
            return 0;
        }
        const effectiveElapsed = this.resolveEffectiveElapsed(elapsed, nowMs, deadlineMs);
        const progress = MathUtils.clamp(effectiveElapsed / Math.max(1, this.durationMs), 0, 1);
        // 両端と頂点の傾きが0になるコサイン曲線で、モーラ中央の折れ曲がりをなくす。
        const emphasis = 0.5 - 0.5 * Math.cos(2 * Math.PI * progress);
        if (talkMode === "chat") {
            const floor = this.sameVowelContinuation ? 0.88 : 0.72;
            const volumeRms =
                aiSpeech.speechVolumeRms ??
                (audioLipSyncFrame?.speaking ? audioLipSyncFrame.volume : undefined);
            const volumeGain = computeSpeechVolumeGain(volumeRms);
            return MathUtils.clamp(
                CHAT_VOWEL_PEAK[this.target] * MathUtils.lerp(floor, 1, emphasis) * volumeGain,
                0,
                1,
            );
        }
        const floor = this.sameVowelContinuation ? 0.8 : 0.5;
        return MathUtils.lerp(floor, 1, emphasis);
    }

    // 再バッファ復帰で期限が延びた場合は残り時間からモーラ内位置を復元し、閉鎖状態から戻せるようにする。
    private resolveEffectiveElapsed(
        elapsed: number,
        nowMs: number,
        deadlineMs: number | undefined,
    ): number {
        if (deadlineMs === undefined || elapsed <= this.durationMs || this.durationMs <= 0) {
            return elapsed;
        }
        return Math.max(0, this.durationMs - Math.max(0, deadlineMs - nowMs));
    }

    private stepPresetToward(
        preset: MouthPreset,
        desired: number,
        dtMs: number,
        timing: CriticalSpringTiming,
    ): void {
        const next = stepCriticalSpring(
            {
                weight: this.weights.get(preset) ?? 0,
                velocity: this.velocities.get(preset) ?? 0,
            },
            desired,
            dtMs,
            timing,
        );
        this.velocities.set(preset, next.velocity);
        this.writeWeight(preset, next.weight);
    }

    private resetVelocities(): void {
        for (const preset of this.velocities.keys()) {
            this.velocities.set(preset, 0);
        }
    }

    private writeWeight(preset: MouthPreset, weight: number): void {
        this.weights.set(preset, weight);
        this.expressionManager.setValue(preset, weight);
    }
}

function resolveCameraMouth(
    snapshot: CharacterBehaviorSnapshot,
    sincroFace?: SincroFaceRetargetFrame,
): SincroFaceRetargetFrame["expressions"] | undefined {
    if (
        (snapshot.audioLipSyncFrame?.speaking ?? snapshot.aiSpeech.isSpeaking) ||
        !snapshot.motionPolicy.allowFaceRetarget ||
        !snapshot.faceMotion.trackingEnabled
    ) {
        return undefined;
    }
    return sincroFace?.expressions;
}
