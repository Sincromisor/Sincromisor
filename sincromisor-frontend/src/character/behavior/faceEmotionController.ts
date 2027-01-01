import type { VRMExpressionManager, VRMExpressionPresetName } from "@pixiv/three-vrm";
import { MathUtils } from "three";
import type { SincroFaceRetargetFrame } from "../retargeting/sincroFaceRetargeter";
import type { CharacterBehaviorSnapshot } from "./characterBehaviorState";
import {
    advanceEmotionTracks,
    computeBlendedEmotionWeights,
    createIdleEmotionTracks,
    type EmotionTrackMap,
    triggerEmotionTrack,
} from "./faceEmotionEnvelope";
import {
    ANIMATED_EMOTION_PRESETS,
    type AnimatedEmotionPreset,
    type EmotionPreset,
    resolveEmotionEnvelopeByCode,
} from "./faceEmotionValues";

type ExpressionWithBinds = {
    binds: unknown[];
};

type ExpressionWithMutableBinds = ExpressionWithBinds & {
    deleteBind: (bind: unknown) => void;
};

const MOUTH_VISEME_PRESETS: readonly VRMExpressionPresetName[] = [
    "aa",
    "ih",
    "ou",
    "oh",
    "ee",
] as const;

const REQUIRED_LOG_PRESETS: readonly EmotionPreset[] = [
    "neutral",
    ...ANIMATED_EMOTION_PRESETS,
] as const;

/**
 * `text_ch` の `expression_code`（先頭 `^N`）を VRM 標準表情プリセットへ適用する制御クラス。
 *
 * 汎用 VRM 対応を優先し、モデル固有の個別モーフは直接触らず標準プリセットだけを操作する。
 * 各プリセットは独立トラックで管理し、感情切替時のクロスフェード・オーバーシュート・
 * 非対称の余韻および `chat` モード待機時の控えめなベース表情を合成する。
 * 口パク viseme と共有される morph bind は初期化時に感情側だけ外して口形との干渉を抑える。
 */
export class FaceEmotionController {
    private readonly expressionManager: VRMExpressionManager;
    private sessionGeneration = 0;
    private handledMessageId: string | undefined;
    private neutralizedSpeechId: number | undefined;
    private tracks: EmotionTrackMap = createIdleEmotionTracks();

    /** 口形との重複 bind を除去し、利用可能な表情一覧をログへ出して初期化する。 */
    constructor(
        expressionManager: VRMExpressionManager,
        private readonly onLog?: (message: string) => void,
    ) {
        this.expressionManager = expressionManager;
        // 口パク(aa/ih/...)と同じ morph target を感情プリセットが触る VRM では、
        // 表情と口の競合で破綻しやすいため初期化時に重複 bind を外す。
        this.detachEmotionBindsOverlappingMouthVisemes();
        // モデル差で感情プリセット未実装のことがあるため、起動時に一覧を残す。
        this.logAvailableExpressions();
        this.onLog?.("[emotion] FaceEmotionController initialized\n");
    }

    /** 行動スナップショットと任意の `sincro` 顔表現から各表情トラックを進め、VRM へ重みを適用する。 */
    update(snapshot: CharacterBehaviorSnapshot, sincroFace?: SincroFaceRetargetFrame): void {
        const sessionReset = this.sessionGeneration !== snapshot.aiSpeech.sessionGeneration;
        if (sessionReset) {
            // 本文の再送判定と再生中の表情は同じ接続世代の中だけで有効にする。
            this.sessionGeneration = snapshot.aiSpeech.sessionGeneration;
            this.resetAllEmotions();
        }
        if (!snapshot.motionPolicy.allowAiEmotion) {
            this.tracks = createIdleEmotionTracks();
            this.writeZeroWeights(this.resolveCameraHappyWeight(snapshot, sincroFace));
            return;
        }

        const speechId = snapshot.aiSpeech.speechId;
        if (
            snapshot.aiSpeech.isSpeaking &&
            speechId !== undefined &&
            snapshot.aiSpeech.expressionCode === undefined &&
            speechId !== this.neutralizedSpeechId
        ) {
            this.neutralizedSpeechId = speechId;
            this.tracks = triggerEmotionTrack(this.tracks, undefined, snapshot.nowMs);
        }

        this.tryTriggerMessageEmotion(snapshot);
        this.tracks = advanceEmotionTracks(this.tracks, snapshot.nowMs);
        this.applyBlendedWeights(snapshot, !sessionReset, sincroFace);
    }

    private tryTriggerMessageEmotion(snapshot: CharacterBehaviorSnapshot): void {
        const msg = snapshot.aiSpeech.lastTextMessage;
        if (msg?.message_type !== "system") {
            return;
        }
        const speechId = snapshot.aiSpeech.speechId;
        if (speechId !== undefined && msg.speech_id !== speechId) {
            return;
        }
        // 同一 message_id のストリーミング更新で表情を再トリガーしない。
        if (msg.message_id === this.handledMessageId) {
            return;
        }
        this.handledMessageId = msg.message_id;

        const code = typeof msg.expression_code === "number" ? msg.expression_code : 0;
        const spec = resolveEmotionEnvelopeByCode(code);
        const preset: EmotionPreset = spec?.preset ?? "neutral";
        const intensity = spec?.intensity ?? 0;
        const presetExists =
            (this.expressionManager.getExpression(preset) ?? undefined) !== undefined;
        // 同じコードでも VRM ごとに見え方が異なるため、調整用に適用結果と強度を残す。
        this.onLog?.(
            `[emotion] apply message_id=${msg.message_id} code=${code} preset=${preset} exists=${presetExists} intensity=${intensity.toFixed(2)}\n`,
        );
        this.tracks = triggerEmotionTrack(this.tracks, spec, snapshot.nowMs);
    }

    private applyBlendedWeights(
        snapshot: CharacterBehaviorSnapshot,
        allowChatBase: boolean,
        sincroFace?: SincroFaceRetargetFrame,
    ): void {
        const hasRelaxedExpression =
            (this.expressionManager.getExpression("relaxed") ?? undefined) !== undefined;
        const applyChatBase =
            allowChatBase &&
            snapshot.talkMode === "chat" &&
            snapshot.motionPolicy.allowAiEmotion &&
            hasRelaxedExpression;
        const weights = computeBlendedEmotionWeights({
            tracks: this.tracks,
            applyChatBase,
        });
        const hasActiveAiEmotion = ANIMATED_EMOTION_PRESETS.some(
            (preset) => this.tracks[preset].mode !== "idle",
        );
        const cameraHappy = hasActiveAiEmotion
            ? 0
            : this.resolveCameraHappyWeight(snapshot, sincroFace);
        for (const preset of ANIMATED_EMOTION_PRESETS) {
            const weight =
                preset === "happy" ? Math.max(weights.happy, cameraHappy) : weights[preset];
            this.expressionManager.setValue(preset, weight);
        }
    }

    private resolveCameraHappyWeight(
        snapshot: CharacterBehaviorSnapshot,
        sincroFace?: SincroFaceRetargetFrame,
    ): number {
        if (
            !snapshot.motionPolicy.allowFaceRetarget ||
            !snapshot.faceMotion.trackingEnabled ||
            snapshot.aiSpeech.isSpeaking ||
            sincroFace === undefined ||
            (this.expressionManager.getExpression("happy") ?? undefined) === undefined
        ) {
            return 0;
        }
        const raw = sincroFace.expressions.happy;
        return Number.isFinite(raw) ? MathUtils.clamp(raw, 0, 1) : 0;
    }

    private resetAllEmotions(): void {
        this.handledMessageId = undefined;
        this.neutralizedSpeechId = undefined;
        this.tracks = createIdleEmotionTracks();
        this.writeZeroWeights();
    }

    private writeZeroWeights(happyOverride = 0): void {
        for (const preset of ANIMATED_EMOTION_PRESETS) {
            this.expressionManager.setValue(preset, preset === "happy" ? happyOverride : 0.0);
        }
    }

    private logAvailableExpressions(): void {
        const names = Object.keys(this.expressionManager.expressionMap).sort();
        const availability = REQUIRED_LOG_PRESETS.map(
            (name) => `${name}:${names.includes(name) ? "yes" : "no"}`,
        ).join(", ");
        const expressionList = names.length === 0 ? "(none)" : names.join(", ");
        this.onLog?.(`[emotion] available expressions: ${expressionList}\n`);
        this.onLog?.(`[emotion] preset availability: ${availability}\n`);
    }

    private detachEmotionBindsOverlappingMouthVisemes(): void {
        // primitive uuid と morph index の組で重複を判定し、共有時だけ感情側 bind を外す。
        const mouthMorphBindKeys = this.collectMouthMorphBindKeys();
        if (mouthMorphBindKeys.size === 0) {
            this.onLog?.(
                "[emotion] mouth-viseme morph bind overlap check skipped (no viseme morph binds)\n",
            );
            return;
        }

        let removedBindCount = 0;
        for (const preset of ANIMATED_EMOTION_PRESETS) {
            removedBindCount += this.detachOverlappingEmotionBinds(preset, mouthMorphBindKeys);
        }
        this.onLog?.(
            `[emotion] detached ${removedBindCount} emotion morph binds overlapping mouth visemes\n`,
        );
    }

    private collectMouthMorphBindKeys(): Set<string> {
        const keys = new Set<string>();
        for (const preset of MOUTH_VISEME_PRESETS) {
            const expression = this.expressionManager.getExpression(preset) ?? undefined;
            if (!hasExpressionBinds(expression)) {
                continue;
            }
            for (const bind of expression.binds) {
                for (const key of extractMorphBindKeys(bind)) {
                    keys.add(key);
                }
            }
        }
        return keys;
    }

    private detachOverlappingEmotionBinds(
        preset: AnimatedEmotionPreset,
        mouthMorphBindKeys: Set<string>,
    ): number {
        const expression = this.expressionManager.getExpression(preset) ?? undefined;
        if (!hasMutableExpressionBinds(expression)) {
            return 0;
        }
        let removedBindCount = 0;
        // deleteBind() で配列が変化するため、スナップショットを走査する。
        for (const bind of [...expression.binds]) {
            const bindKeys = extractMorphBindKeys(bind);
            if (bindKeys.some((key) => mouthMorphBindKeys.has(key))) {
                expression.deleteBind(bind);
                removedBindCount += 1;
            }
        }
        return removedBindCount;
    }
}

function extractMorphBindKeys(bind: unknown): string[] {
    // MorphTargetBind だけを対象にし、Material/Texture 系 bind は干渉対象にしない。
    if (!bind || typeof bind !== "object" || !("index" in bind) || !("primitives" in bind)) {
        return [];
    }
    if (typeof bind.index !== "number" || !Array.isArray(bind.primitives)) {
        return [];
    }
    return bind.primitives
        .map((primitive) => primitiveUuid(primitive))
        .filter((uuid): uuid is string => uuid !== undefined)
        .map((uuid) => `${uuid}:${bind.index}`);
}

function hasExpressionBinds(value: unknown): value is ExpressionWithBinds {
    return !!value && typeof value === "object" && "binds" in value && Array.isArray(value.binds);
}

function hasMutableExpressionBinds(value: unknown): value is ExpressionWithMutableBinds {
    return (
        hasExpressionBinds(value) && "deleteBind" in value && typeof value.deleteBind === "function"
    );
}

function primitiveUuid(value: unknown): string | undefined {
    if (!value || typeof value !== "object" || !("uuid" in value)) {
        return undefined;
    }
    return typeof value.uuid === "string" ? value.uuid : undefined;
}
