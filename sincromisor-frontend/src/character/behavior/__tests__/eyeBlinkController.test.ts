import {
    VRMExpression,
    VRMExpressionManager,
    type VRMExpressionPresetName,
} from "@pixiv/three-vrm";
import { describe, expect, it } from "vitest";
import { createDefaultFaceMotionSnapshot } from "../../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import {
    buildCharacterBehaviorSnapshot,
    createDefaultBehaviorAiSpeechSnapshot,
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorPoseMotionSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "../characterBehaviorSnapshots";
import { buildCharacterMotionPolicy } from "../characterBehaviorStateDerivation";
import type { CharacterBehaviorSnapshot } from "../characterBehaviorTypes";
import { BLINK_INTERVAL_BY_STATE, EYE_BEHAVIOR_CONFIG } from "../eyeBehaviorValues";
import { EyeBlinkController } from "../eyeBlinkController";
import {
    evaluateBlinkWeight,
    resolveBlinkDurationMs,
    sampleBlinkIntervalMs,
} from "../eyeBlinkTiming";

function createSequenceRandom(values: number[]): () => number {
    let index = 0;
    return () => {
        const value = values[Math.min(index, values.length - 1)] ?? 0.5;
        index += 1;
        return value;
    };
}

function createBlinkManager(presets: VRMExpressionPresetName[]) {
    const manager = new VRMExpressionManager();
    for (const preset of presets) {
        manager.registerExpression(new VRMExpression(preset));
    }
    return manager;
}

function createSnapshot(
    nowMs: number,
    overrides?: {
        state?: CharacterBehaviorSnapshot["state"];
        expressionCode?: number;
        aiLastUpdatedAtMs?: number;
    },
): CharacterBehaviorSnapshot {
    const state = overrides?.state ?? "idle";
    const poseMotion = createDefaultBehaviorPoseMotionSnapshot();
    return buildCharacterBehaviorSnapshot({
        talkMode: "chat",
        motionPolicy: buildCharacterMotionPolicy({
            talkMode: "chat",
            talkModeChangedAtMs: 0,
            poseMotion,
            nowMs,
        }),
        state,
        previousState: "idle",
        stateChangedAtMs: 0,
        nowMs,
        vad: createDefaultBehaviorVadSnapshot(),
        gaze: createDefaultBehaviorGazeSnapshot(),
        faceMotion: createDefaultFaceMotionSnapshot(),
        poseMotion,
        aiSpeech: {
            ...createDefaultBehaviorAiSpeechSnapshot(),
            expressionCode: overrides?.expressionCode,
            lastUpdatedAtMs: overrides?.aiLastUpdatedAtMs,
        },
    });
}

describe("eyeBlinkTiming", () => {
    it("指数分布の間隔サンプリングは状態別の平均差を持ち、最小・最大へクランプされる", () => {
        const minSample = sampleBlinkIntervalMs("idle", () => 0);
        const maxSample = sampleBlinkIntervalMs("idle", () => 0.999999);
        expect(minSample).toBe(BLINK_INTERVAL_BY_STATE.idle.minMs);
        expect(maxSample).toBe(BLINK_INTERVAL_BY_STATE.idle.maxMs);

        const thinkingMean = sampleBlinkIntervalMs("thinking", () => 1 - Math.exp(-1));
        const speakingMean = sampleBlinkIntervalMs("user_speaking", () => 1 - Math.exp(-1));
        expect(thinkingMean).toBeCloseTo(BLINK_INTERVAL_BY_STATE.thinking.meanMs, 0);
        expect(speakingMean).toBeCloseTo(BLINK_INTERVAL_BY_STATE.user_speaking.meanMs, 0);
        expect(thinkingMean).toBeLessThan(speakingMean);
    });

    it("非対称イージング曲線は速く閉じて一瞬留まり、緩やかに開く", () => {
        expect(evaluateBlinkWeight(0)).toBe(0);
        expect(evaluateBlinkWeight(1)).toBe(0);
        expect(evaluateBlinkWeight(EYE_BEHAVIOR_CONFIG.blinkCloseRatio + 0.02)).toBe(1);

        const earlyClose = evaluateBlinkWeight(EYE_BEHAVIOR_CONFIG.blinkCloseRatio * 0.5);
        const midDuration = evaluateBlinkWeight(0.5);
        const lateOpen = evaluateBlinkWeight(0.8);
        expect(earlyClose).toBeGreaterThan(0.6);
        expect(midDuration).toBeGreaterThan(0.65);
        expect(lateOpen).toBeGreaterThan(0.05);
        expect(lateOpen).toBeLessThan(midDuration);
        expect(EYE_BEHAVIOR_CONFIG.blinkCloseRatio).toBeLessThan(
            1 - EYE_BEHAVIOR_CONFIG.blinkCloseRatio - EYE_BEHAVIOR_CONFIG.blinkHoldRatio,
        );
    });

    it("低 FPS のフレーム間隔では持続時間を伸ばし、60fps/30fps では規定値を維持する", () => {
        expect(resolveBlinkDurationMs(16.7)).toBe(EYE_BEHAVIOR_CONFIG.blinkDurationMs);
        expect(resolveBlinkDurationMs(33.3)).toBe(EYE_BEHAVIOR_CONFIG.blinkDurationMs);
        const idle15fpsDuration = resolveBlinkDurationMs(66.7);
        expect(idle15fpsDuration).toBeGreaterThan(EYE_BEHAVIOR_CONFIG.blinkDurationMs);
        expect(idle15fpsDuration).toBeLessThanOrEqual(EYE_BEHAVIOR_CONFIG.lowFpsBlinkMaxDurationMs);
    });
});

describe("EyeBlinkController", () => {
    it("ダブルブリンクは低確率で 2 回目を続けて発火し、3 回目へは連鎖しない", () => {
        const manager = createBlinkManager(["blink"]);
        // 1回目間隔(u=0.0 -> minMs=1200) -> 完了時にダブルブリンク判定(0.01 < 0.12)
        // -> ギャップ(0.0 -> 90ms) -> 2回目完了時は 0.01 でも連鎖しない
        const random = createSequenceRandom([0.0, 0.01, 0.0, 0.01, 0.99]);
        const controller = new EyeBlinkController(manager, new Set(["blink"]), {
            nowMs: 0,
            random,
        });

        // 10ms 刻みで 60fps 相当の通常間隔を維持したまま進行させる
        const stepTo = (targetMs: number) => {
            for (let t = Math.ceil((lastT + 1) / 10) * 10; t <= targetMs; t += 10) {
                controller.apply(createSnapshot(t), t);
                lastT = t;
            }
        };
        let lastT = 1190;
        controller.apply(createSnapshot(1190), 1190);
        stepTo(1200);
        stepTo(1260);
        expect(manager.getValue("blink")).toBe(1);

        // 1回目完了（170ms経過）直後は開眼し、90ms後の 1460ms で2回目が開始される
        stepTo(1370);
        expect(manager.getValue("blink")).toBe(0);
        stepTo(1520);
        expect(manager.getValue("blink")).toBe(1);

        // 2回目完了後はダブルブリンクへ連鎖せず、次の通常間隔まで開眼を維持する
        stepTo(1630);
        expect(manager.getValue("blink")).toBe(0);
        stepTo(1850);
        expect(manager.getValue("blink")).toBe(0);
    });

    it("大きなサッカード通知は確率的・クールダウン付きでまばたきを誘発する", () => {
        const manager = createBlinkManager(["blinkLeft", "blinkRight"]);
        const controller = new EyeBlinkController(manager, new Set(["blinkLeft", "blinkRight"]), {
            nowMs: 0,
            random: createSequenceRandom([0.9, 0.1, 0.9, 0.1]),
        });

        // しきい値未満の微小視線移動では発火しない
        expect(controller.notifySaccade(0.02, 100)).toBe(false);
        // しきい値以上のサッカードで発火する
        expect(controller.notifySaccade(0.08, 200)).toBe(true);
        controller.apply(createSnapshot(260), 260);
        expect(manager.getValue("blinkLeft")).toBe(1);
        expect(manager.getValue("blinkRight")).toBe(1);

        // 完了直後のクールダウン中は再誘発しない
        controller.apply(createSnapshot(370), 370);
        expect(controller.notifySaccade(0.09, 600)).toBe(false);
        // クールダウン経過後は再び誘発できる
        expect(controller.notifySaccade(0.09, 1300)).toBe(true);
    });

    it("15fps 静止待機中はまばたきが複数フレームにわたって滑らかに描画される", () => {
        const manager = createBlinkManager(["blink"]);
        const controller = new EyeBlinkController(manager, new Set(["blink"]), {
            nowMs: 0,
            random: createSequenceRandom([0.0, 0.99]),
        });
        const dt = 1000 / 15;
        let t = 0;
        // 15fps 間隔を数フレーム与えて平滑フレーム間隔を収束させる
        for (let i = 0; i < 10; i += 1) {
            t += dt;
            controller.apply(createSnapshot(t), t);
        }

        const samples: number[] = [];
        for (let i = 0; i < 12; i += 1) {
            t += dt;
            controller.apply(createSnapshot(t), t);
            const value = manager.getValue("blink") ?? 0;
            if (value > 0.01) {
                samples.push(value);
            }
        }
        expect(samples.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...samples)).toBeGreaterThan(0.8);
    });

    it("驚き抑制中はまばたきを抑え、resetClock は途中のまばたきを解除する", () => {
        const manager = createBlinkManager(["blink"]);
        const controller = new EyeBlinkController(manager, new Set(["blink"]), {
            nowMs: 0,
            random: createSequenceRandom([0.0, 0.99]),
        });

        controller.apply(
            createSnapshot(1500, { expressionCode: 5, aiLastUpdatedAtMs: 1400 }),
            1500,
        );
        expect(manager.getValue("blink")).toBe(0);
        expect(controller.notifySaccade(0.1, 1600)).toBe(false);

        controller.apply(createSnapshot(3000), 3000);
        controller.apply(createSnapshot(3060), 3060);
        expect(manager.getValue("blink")).toBe(1);

        controller.resetClock();
        controller.apply(createSnapshot(10000), 10000);
        expect(manager.getValue("blink")).toBe(0);
    });
});
