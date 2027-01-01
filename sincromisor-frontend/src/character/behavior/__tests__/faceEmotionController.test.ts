import { VRMExpression, VRMExpressionManager } from "@pixiv/three-vrm";
import { expect, it, vi } from "vitest";
import {
    NEUTRAL_SINCRO_FACE_EXPRESSIONS,
    NEUTRAL_SINCRO_FACE_HEAD,
    type SincroFaceRetargetFrame,
} from "../../retargeting/sincroFaceRetargetTypes";
import { type CharacterBehaviorSnapshot, CharacterBehaviorState } from "../characterBehaviorState";
import { FaceEmotionController } from "../faceEmotionController";
import {
    computeBlendedEmotionWeights,
    createIdleEmotionTracks,
    evaluateEmotionAttackValue,
    triggerEmotionTrack,
} from "../faceEmotionEnvelope";
import { CHAT_BASE_RELAXED_WEIGHT, resolveEmotionEnvelopeByCode } from "../faceEmotionValues";

function createEmotionExpressions(
    presets: string[] = ["relaxed", "happy", "sad", "angry", "surprised"],
): VRMExpressionManager {
    const expressions = new VRMExpressionManager();
    for (const preset of presets) {
        expressions.registerExpression(new VRMExpression(preset));
    }
    return expressions;
}

function createEmotionSnapshot(overrides?: {
    nowMs?: number;
    talkMode?: "chat" | "sincro" | "translate";
    allowAiEmotion?: boolean;
    allowFaceRetarget?: boolean;
    trackingEnabled?: boolean;
    sessionGeneration?: number;
    isSpeaking?: boolean;
    speechId?: number;
    expressionCode?: number;
    messageId?: string;
}): CharacterBehaviorSnapshot {
    const initial = CharacterBehaviorState.getManager().update(0);
    const speechId = overrides?.speechId ?? 1;
    const messageId = overrides?.messageId;
    return {
        ...initial,
        talkMode: overrides?.talkMode ?? "chat",
        faceMotion: {
            ...initial.faceMotion,
            trackingEnabled: overrides?.trackingEnabled ?? initial.faceMotion.trackingEnabled,
        },
        motionPolicy: {
            ...initial.motionPolicy,
            allowAiEmotion: overrides?.allowAiEmotion ?? true,
            allowFaceRetarget:
                overrides?.allowFaceRetarget ?? initial.motionPolicy.allowFaceRetarget,
        },
        aiSpeech: {
            ...initial.aiSpeech,
            sessionGeneration: overrides?.sessionGeneration ?? 0,
            isSpeaking: overrides?.isSpeaking ?? false,
            speechId:
                messageId === undefined && overrides?.speechId === undefined ? undefined : speechId,
            expressionCode: overrides?.expressionCode,
            lastTextMessage:
                messageId === undefined
                    ? undefined
                    : {
                          message_id: messageId,
                          message_type: "system",
                          expression_code: overrides?.expressionCode,
                          message: "test",
                          speaker_id: "system",
                          speaker_name: "system",
                          speech_id: speechId,
                          created_at: overrides?.nowMs ?? 0,
                      },
        },
        nowMs: overrides?.nowMs ?? 0,
    };
}

it("診断管理なしで表情と口形を分離し、同じメッセージを再適用せずログを返す", () => {
    const expressions = new VRMExpressionManager();
    const mouth = new VRMExpression("aa");
    const happy = new VRMExpression("happy");
    const bind = {
        index: 0,
        primitives: [{ uuid: "mouth" }],
        applyWeight() {},
        clearAppliedWeight() {},
    };
    mouth.addBind(bind);
    happy.addBind(bind);
    expressions.registerExpression(mouth);
    expressions.registerExpression(happy);
    const log = vi.fn();
    const controller = new FaceEmotionController(expressions, log);
    expect(happy.binds).toHaveLength(0);
    expect(mouth.binds).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(
        "[emotion] detached 1 emotion morph binds overlapping mouth visemes\n",
    );
    const snapshot = createEmotionSnapshot({
        nowMs: 0,
        allowAiEmotion: true,
        messageId: "same",
        expressionCode: 4,
        speechId: 1,
    });
    controller.update(snapshot);
    controller.update({ ...snapshot, nowMs: 180 });
    expect(expressions.getValue("happy")).toBe(0.34);
    expect(
        log.mock.calls.filter(([message]) => message.includes("apply message_id=")),
    ).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(
        "[emotion] apply message_id=same code=4 preset=happy exists=true intensity=0.34\n",
    );
    const disconnected = new FaceEmotionController(expressions);
    disconnected.update(snapshot);
    disconnected.update({ ...snapshot, nowMs: 180 });
    expect(expressions.getValue("happy")).toBe(0.34);
});

it("感情切替時に旧感情を即0へ落とさず新感情とクロスフェードする", () => {
    const expressions = createEmotionExpressions();
    const controller = new FaceEmotionController(expressions);

    // まず happy をホールド状態まで立ち上げる。
    controller.update(
        createEmotionSnapshot({ nowMs: 0, messageId: "m1", expressionCode: 4, speechId: 1 }),
    );
    controller.update(
        createEmotionSnapshot({ nowMs: 200, messageId: "m1", expressionCode: 4, speechId: 1 }),
    );
    expect(expressions.getValue("happy")).toBeCloseTo(0.34, 4);

    // sad へ切り替えた直後の中間フレームでは、両方のプリセットが同時に > 0 になる。
    controller.update(
        createEmotionSnapshot({ nowMs: 250, messageId: "m2", expressionCode: 2, speechId: 2 }),
    );
    controller.update(
        createEmotionSnapshot({ nowMs: 320, messageId: "m2", expressionCode: 2, speechId: 2 }),
    );
    const happyDuringCrossfade = expressions.getValue("happy") ?? 0;
    const sadDuringCrossfade = expressions.getValue("sad") ?? 0;
    expect(happyDuringCrossfade).toBeGreaterThan(0);
    expect(happyDuringCrossfade).toBeLessThan(0.34);
    expect(sadDuringCrossfade).toBeGreaterThan(0);

    // 十分な時間が経過すると旧感情 happy は 0 に収束する。
    controller.update(
        createEmotionSnapshot({ nowMs: 1200, messageId: "m2", expressionCode: 2, speechId: 2 }),
    );
    expect(expressions.getValue("happy")).toBe(0);
    expect(expressions.getValue("sad")).toBeCloseTo(0.32, 4);
});

it("surprised と happy で立ち上がり時にオーバーシュートしてから目標値へ収束する", () => {
    const expressions = createEmotionExpressions();
    const controller = new FaceEmotionController(expressions);

    // surprised (attackMs=110, intensity=0.46, overshoot=1.22)
    controller.update(
        createEmotionSnapshot({ nowMs: 0, messageId: "s1", expressionCode: 5, speechId: 1 }),
    );
    controller.update(
        createEmotionSnapshot({ nowMs: 60, messageId: "s1", expressionCode: 5, speechId: 1 }),
    );
    const surprisedPeak = expressions.getValue("surprised") ?? 0;
    expect(surprisedPeak).toBeGreaterThan(0.46);
    expect(surprisedPeak).toBeLessThanOrEqual(1);
    controller.update(
        createEmotionSnapshot({ nowMs: 110, messageId: "s1", expressionCode: 5, speechId: 1 }),
    );
    expect(expressions.getValue("surprised")).toBeCloseTo(0.46, 4);

    // happy (attackMs=160, intensity=0.34, overshoot=1.18)
    controller.update(
        createEmotionSnapshot({ nowMs: 1000, messageId: "h1", expressionCode: 4, speechId: 2 }),
    );
    controller.update(
        createEmotionSnapshot({ nowMs: 1088, messageId: "h1", expressionCode: 4, speechId: 2 }),
    );
    const happyPeak = expressions.getValue("happy") ?? 0;
    expect(happyPeak).toBeGreaterThan(0.34);
    expect(happyPeak).toBeLessThanOrEqual(1);
    controller.update(
        createEmotionSnapshot({ nowMs: 1160, messageId: "h1", expressionCode: 4, speechId: 2 }),
    );
    expect(expressions.getValue("happy")).toBeCloseTo(0.34, 4);
});

it("立ち上がりより戻りが長い非対称余韻カーブで滑らかに減衰する", () => {
    const expressions = createEmotionExpressions();
    const controller = new FaceEmotionController(expressions);
    const spec = resolveEmotionEnvelopeByCode(5);
    expect(spec).toBeDefined();
    const attackMs = spec?.attackMs ?? 0;
    const holdMs = spec?.holdMs ?? 0;
    const releaseMs = spec?.releaseMs ?? 0;
    expect(releaseMs).toBeGreaterThan(attackMs * 2);

    controller.update(
        createEmotionSnapshot({ nowMs: 0, messageId: "r1", expressionCode: 5, speechId: 1 }),
    );
    const holdEndMs = attackMs + holdMs;
    controller.update(
        createEmotionSnapshot({
            nowMs: holdEndMs,
            messageId: "r1",
            expressionCode: 5,
            speechId: 1,
        }),
    );
    expect(expressions.getValue("surprised")).toBeCloseTo(0.46, 4);

    // リリース序盤（attackMs 経過後）でも余韻が十分に残っている。
    controller.update(
        createEmotionSnapshot({
            nowMs: holdEndMs + attackMs,
            messageId: "r1",
            expressionCode: 5,
            speechId: 1,
        }),
    );
    const earlyRelease = expressions.getValue("surprised") ?? 0;
    expect(earlyRelease).toBeGreaterThan(0.2);
    expect(earlyRelease).toBeLessThan(0.46);

    // リリース後半はさらに緩やかに 0 へ近づく。
    controller.update(
        createEmotionSnapshot({
            nowMs: holdEndMs + releaseMs * 0.7,
            messageId: "r1",
            expressionCode: 5,
            speechId: 1,
        }),
    );
    const lateRelease = expressions.getValue("surprised") ?? 0;
    expect(lateRelease).toBeGreaterThan(0);
    expect(lateRelease).toBeLessThan(earlyRelease);

    controller.update(
        createEmotionSnapshot({
            nowMs: holdEndMs + releaseMs,
            messageId: "r1",
            expressionCode: 5,
            speechId: 1,
        }),
    );
    expect(expressions.getValue("surprised")).toBe(0);
});

it("chat 待機時の微弱ベース表情を適用・調停し、無効化や世代切替で0へ戻す", () => {
    const expressions = createEmotionExpressions();
    const controller = new FaceEmotionController(expressions);

    // chat モード通常待機時は控えめな relaxed が入る。
    controller.update(createEmotionSnapshot({ nowMs: 0, talkMode: "chat", allowAiEmotion: true }));
    expect(expressions.getValue("relaxed")).toBeCloseTo(CHAT_BASE_RELAXED_WEIGHT, 4);

    // 他感情が強いときはベース表情を抑える。
    controller.update(
        createEmotionSnapshot({
            nowMs: 100,
            talkMode: "chat",
            allowAiEmotion: true,
            messageId: "joy",
            expressionCode: 4,
            speechId: 1,
        }),
    );
    controller.update(
        createEmotionSnapshot({
            nowMs: 260,
            talkMode: "chat",
            allowAiEmotion: true,
            messageId: "joy",
            expressionCode: 4,
            speechId: 1,
        }),
    );
    expect(expressions.getValue("happy")).toBeCloseTo(0.34, 4);
    expect(expressions.getValue("relaxed")).toBe(0);

    // allowAiEmotion=false で全プリセットが即 0 に戻る。
    controller.update(
        createEmotionSnapshot({ nowMs: 300, talkMode: "chat", allowAiEmotion: false }),
    );
    expect(expressions.getValue("happy")).toBe(0);
    expect(expressions.getValue("relaxed")).toBe(0);

    // sincro モードでは chat ベース表情を入れない。
    controller.update(
        createEmotionSnapshot({ nowMs: 400, talkMode: "sincro", allowAiEmotion: true }),
    );
    expect(expressions.getValue("relaxed")).toBe(0);

    // chat に戻り感情を出したあと、sessionGeneration 更新で全プリセットを 0 へリセットする。
    controller.update(
        createEmotionSnapshot({
            nowMs: 500,
            talkMode: "chat",
            allowAiEmotion: true,
            sessionGeneration: 0,
            messageId: "sad-1",
            expressionCode: 2,
            speechId: 2,
        }),
    );
    controller.update(
        createEmotionSnapshot({
            nowMs: 600,
            talkMode: "chat",
            allowAiEmotion: true,
            sessionGeneration: 0,
            messageId: "sad-1",
            expressionCode: 2,
            speechId: 2,
        }),
    );
    expect(expressions.getValue("sad")).toBeGreaterThan(0);
    controller.update(
        createEmotionSnapshot({
            nowMs: 650,
            talkMode: "chat",
            allowAiEmotion: true,
            sessionGeneration: 1,
        }),
    );
    expect(expressions.getValue("sad")).toBe(0);
    expect(expressions.getValue("relaxed")).toBe(0);
});

it("relaxed を持たないモデルでも待機ベース表情を安全に無視する", () => {
    const expressions = createEmotionExpressions(["happy", "sad"]);
    const setValueSpy = vi.spyOn(expressions, "setValue");
    const controller = new FaceEmotionController(expressions);
    controller.update(createEmotionSnapshot({ nowMs: 0, talkMode: "chat", allowAiEmotion: true }));
    expect(setValueSpy).toHaveBeenCalledWith("relaxed", 0);
    expect(setValueSpy).not.toHaveBeenCalledWith("relaxed", CHAT_BASE_RELAXED_WEIGHT);
});

it("高強度のオーバーシュートや複数感情重複時でも重みと総和を[0, 1]に安全制限する", () => {
    const clampedPeak = evaluateEmotionAttackValue({
        startValue: 0,
        targetIntensity: 0.95,
        progress: 0.55,
        overshootMultiplier: 1.25,
    });
    expect(clampedPeak).toBe(1);

    let tracks = createIdleEmotionTracks();
    tracks = triggerEmotionTrack(
        tracks,
        {
            preset: "happy",
            intensity: 0.9,
            attackMs: 100,
            holdMs: 500,
            releaseMs: 500,
            overshootMultiplier: 1,
        },
        0,
    );
    tracks = triggerEmotionTrack(
        tracks,
        {
            preset: "surprised",
            intensity: 0.9,
            attackMs: 100,
            holdMs: 500,
            releaseMs: 500,
            overshootMultiplier: 1,
        },
        100,
    );
    tracks = triggerEmotionTrack(
        tracks,
        {
            preset: "angry",
            intensity: 0.9,
            attackMs: 100,
            holdMs: 500,
            releaseMs: 500,
            overshootMultiplier: 1,
        },
        150,
    );
    const weights = computeBlendedEmotionWeights({ tracks, applyChatBase: true });
    const sum = weights.relaxed + weights.happy + weights.sad + weights.angry + weights.surprised;
    expect(sum).toBeLessThanOrEqual(1);
    for (const value of Object.values(weights)) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
    }
});

function createSincroFaceFrame(happy: number): SincroFaceRetargetFrame {
    return {
        active: true,
        confidence: 0.9,
        head: NEUTRAL_SINCRO_FACE_HEAD,
        expressions: {
            ...NEUTRAL_SINCRO_FACE_EXPRESSIONS,
            happy,
        },
    };
}

it("sincro モードでカメラ笑顔 happy を反映し、AI発話・無効化時に 0 へ調停する", () => {
    const expressions = createEmotionExpressions();
    const controller = new FaceEmotionController(expressions);
    const smileFrame = createSincroFaceFrame(0.32);

    // allowAiEmotion=false でも allowFaceRetarget=true かつ trackingEnabled=true なら反映される。
    controller.update(
        createEmotionSnapshot({
            nowMs: 100,
            talkMode: "sincro",
            allowAiEmotion: false,
            allowFaceRetarget: true,
            trackingEnabled: true,
            isSpeaking: false,
        }),
        smileFrame,
    );
    expect(expressions.getValue("happy")).toBeCloseTo(0.32, 4);
    expect(expressions.getValue("relaxed")).toBe(0);

    // AI 発話中はカメラ笑顔を抑えて 0 に調停する。
    controller.update(
        createEmotionSnapshot({
            nowMs: 150,
            talkMode: "sincro",
            allowAiEmotion: false,
            allowFaceRetarget: true,
            trackingEnabled: true,
            isSpeaking: true,
        }),
        smileFrame,
    );
    expect(expressions.getValue("happy")).toBe(0);

    // allowFaceRetarget=false になったら解除する。
    controller.update(
        createEmotionSnapshot({
            nowMs: 200,
            talkMode: "chat",
            allowAiEmotion: false,
            allowFaceRetarget: false,
            trackingEnabled: true,
            isSpeaking: false,
        }),
        smileFrame,
    );
    expect(expressions.getValue("happy")).toBe(0);

    // trackingEnabled=false でも解除する。
    controller.update(
        createEmotionSnapshot({
            nowMs: 250,
            talkMode: "sincro",
            allowAiEmotion: false,
            allowFaceRetarget: true,
            trackingEnabled: false,
            isSpeaking: false,
        }),
        smileFrame,
    );
    expect(expressions.getValue("happy")).toBe(0);
});

it("AI 感情再生中はカメラ笑顔よりも AI 感情を優先し、happy 欠損モデルでも安全に動作する", () => {
    const expressions = createEmotionExpressions();
    const controller = new FaceEmotionController(expressions);
    const smileFrame = createSincroFaceFrame(0.45);

    controller.update(
        createEmotionSnapshot({
            nowMs: 0,
            talkMode: "chat",
            allowAiEmotion: true,
            allowFaceRetarget: true,
            trackingEnabled: true,
            messageId: "ai-sad",
            expressionCode: 2,
            speechId: 1,
        }),
        smileFrame,
    );
    controller.update(
        createEmotionSnapshot({
            nowMs: 200,
            talkMode: "chat",
            allowAiEmotion: true,
            allowFaceRetarget: true,
            trackingEnabled: true,
            messageId: "ai-sad",
            expressionCode: 2,
            speechId: 1,
        }),
        smileFrame,
    );
    expect(expressions.getValue("sad")).toBeCloseTo(0.32, 4);
    expect(expressions.getValue("happy")).toBe(0);

    // happy プリセットを持たないモデルでも例外を出さず無視する。
    const noHappyExpressions = createEmotionExpressions(["relaxed", "sad"]);
    const noHappyController = new FaceEmotionController(noHappyExpressions);
    expect(() => {
        noHappyController.update(
            createEmotionSnapshot({
                nowMs: 0,
                talkMode: "sincro",
                allowAiEmotion: false,
                allowFaceRetarget: true,
                trackingEnabled: true,
            }),
            smileFrame,
        );
    }).not.toThrow();
    expect(noHappyExpressions.getValue("happy")).toBeNull();
});
