import type { VRMExpressionManager } from "@pixiv/three-vrm";
import { MathUtils } from "three";
import type { SincroFaceRetargetFrame } from "../retargeting/sincroFaceRetargeter";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";

type MouthPreset = "aa" | "ih" | "ou" | "ee" | "oh";
const VOWEL_PRESETS = new Map<string, MouthPreset>([
    ["A", "aa"],
    ["I", "ih"],
    ["U", "ou"],
    ["E", "ee"],
    ["O", "oh"],
] as const);

// 母音の切り替えと、後続音がないときに口を閉じる時間。
const BLEND_MS = 48;

/**
 * カメラの顔追従と `telop_ch` の母音情報から、VRM の口形を制御する。
 *
 * キャラクターの発話中は合成音声と同期する母音口形を優先し、母音未着時もカメラ口形へ戻さない。
 * 発話していない間だけカメラ口形を適用する。
 */
export class FaceMorphController {
    private readonly expressionManager: VRMExpressionManager;
    private readonly weights = new Map<MouthPreset, number>();
    private from = new Map<MouthPreset, number>();
    private moraId?: number;
    private target?: MouthPreset;
    private startMs = 0;
    private durationMs = 0;

    /** 利用可能な標準母音表情を検出し、モデル差で欠けた口形を安全に無視できるようにする。 */
    constructor(expressionManager: VRMExpressionManager) {
        this.expressionManager = expressionManager;
        for (const preset of VOWEL_PRESETS.values()) {
            const expression = this.expressionManager.getExpression(preset) ?? undefined;
            if (expression !== undefined) {
                this.weights.set(preset, 0);
            }
        }
    }

    /** キャラクター全体と同じ描画ループで、現在の優先入力に応じた口形を適用する。 */
    update(snapshot: CharacterBehaviorSnapshot, sincroFace?: SincroFaceRetargetFrame): void {
        const speech = snapshot.aiSpeech;
        if (
            snapshot.motionPolicy.allowAiLipSync &&
            speech.isSpeaking &&
            speech.currentMoraId !== undefined
        ) {
            const target = VOWEL_PRESETS.get(speech.currentVowel?.toUpperCase() ?? "");
            if (this.moraId !== speech.currentMoraId || target !== this.target) {
                // 同じ母音が続くときも、境目では直前に表示した開きを引き継ぐ。
                this.from = new Map(this.weights);
                this.target = target;
                this.moraId = speech.currentMoraId;
                this.startMs = snapshot.nowMs;
                this.durationMs = Math.max(0, speech.currentLengthSeconds * 1000);
            }
            this.blendMouth(snapshot.nowMs);
            return;
        }

        this.moraId = undefined;
        const camera =
            !speech.isSpeaking &&
            snapshot.motionPolicy.allowFaceRetarget &&
            snapshot.faceMotion.trackingEnabled
                ? sincroFace?.expressions
                : undefined;
        for (const preset of this.weights.keys()) {
            this.writeWeight(preset, MathUtils.clamp(camera?.[preset] ?? 0, 0, 1));
        }
    }

    /** 母音の中央で最も大きく開き、音の終わりに残した開きを次の口形へつなぐ。 */
    private blendMouth(nowMs: number): void {
        const elapsed = Math.max(0, nowMs - this.startMs);
        const progress = Math.min(1, elapsed / Math.max(1, this.durationMs));
        // 両端には半分の開きを残す。長音の境目で閉じず、一音の後半でも口元が動く。
        const openness = 1 - Math.abs(progress - 0.5);
        const attack = Math.min(1, elapsed / Math.max(1, Math.min(BLEND_MS, this.durationMs / 2)));
        const release = 1 - MathUtils.clamp((elapsed - this.durationMs) / BLEND_MS, 0, 1);
        for (const preset of this.weights.keys()) {
            const weight = MathUtils.lerp(
                this.from.get(preset) ?? 0,
                preset === this.target ? openness : 0,
                attack,
            );
            this.writeWeight(preset, weight * release);
        }
    }

    private writeWeight(preset: MouthPreset, weight: number): void {
        this.weights.set(preset, weight);
        this.expressionManager.setValue(preset, weight);
    }
}
