import type { VRMExpressionManager, VRMExpressionPresetName } from "@pixiv/three-vrm";
import { describe, expect, it } from "vitest";
import { createDefaultFaceMotionSnapshot } from "../../../features/gaze/faceTracking/sincroFaceMotionSnapshotClone";
import type { SincroFaceRetargetFrame } from "../../retargeting/sincroFaceRetargeter";
import {
    buildCharacterBehaviorSnapshot,
    createDefaultBehaviorAiSpeechSnapshot,
    createDefaultBehaviorGazeSnapshot,
    createDefaultBehaviorPoseMotionSnapshot,
    createDefaultBehaviorVadSnapshot,
} from "../characterBehaviorSnapshots";
import { buildCharacterMotionPolicy } from "../characterBehaviorStateDerivation";
import type {
    CharacterBehaviorAiSpeechSnapshot,
    CharacterBehaviorSnapshot,
    CharacterTalkMode,
} from "../characterBehaviorTypes";
import { FaceMorphController } from "../faceMorphController";

const MOUTH_PRESETS: VRMExpressionPresetName[] = ["aa", "ih", "ou", "oh", "ee"];

describe("FaceMorphController", () => {
    it("sincro モードでも AI リップシンクを許可する", () => {
        const policy = buildCharacterMotionPolicy({
            talkMode: "sincro",
            talkModeChangedAtMs: 0,
            poseMotion: createDefaultBehaviorPoseMotionSnapshot(),
            nowMs: 1000,
        });

        expect(policy.allowAiLipSync).toBe(true);
    });

    it("AI 発話中はカメラ口形より母音口形を優先する", () => {
        const { controller, values } = createController();
        const speech = {
            ...createDefaultBehaviorAiSpeechSnapshot(),
            isSpeaking: true,
            currentMoraId: 1,
            currentVowel: "A",
            currentLengthSeconds: 0.1,
        };

        controller.update(createSnapshot(0, speech), cameraMouth());
        controller.update(createSnapshot(50, speech), cameraMouth());

        expect(values.get("aa")).toBeGreaterThan(0.7);
        expect(values.get("ih")).toBe(0);
        expect(values.get("ou")).toBe(0);
        expect(values.get("oh")).toBe(0);
        expect(values.get("ee")).toBe(0);
    });

    it("母音の途中で開きが最大になり、後半は次の音に向けて徐々に緩んで後続なしなら閉じる", () => {
        const { controller, values } = createController();
        const speech = {
            ...createDefaultBehaviorAiSpeechSnapshot(),
            isSpeaking: true,
            currentMoraId: 1,
            currentVowel: "o",
            currentLengthSeconds: 0.24,
        };
        const samples = new Map<number, number>();
        for (let time = 0; time <= 520; time += 20) {
            controller.update(createSnapshot(time, speech));
            samples.set(time, values.get("oh") ?? 0);
        }

        expect(samples.get(0)).toBe(0);
        const mid = samples.get(120) ?? 0;
        const late = samples.get(240) ?? 0;
        const graceEnd = samples.get(260) ?? 0;
        const closed = samples.get(520) ?? 0;
        expect(mid).toBeGreaterThan(0.9);
        expect(late).toBeGreaterThan(0.45);
        expect(late).toBeLessThan(mid);
        // 20ms の送信境界超過ではまだ閉じ始めて大きく落ち込まない。
        expect(graceEnd).toBeGreaterThan(0.45);
        expect(closed).toBeLessThan(0.01);
    });

    it("chatの連続発話では母音ごとに開きを抑え、60fpsでカタつかず境目をつないで無音で閉じる", () => {
        const { controller, values } = createController();
        const moras = [
            ["a", "aa", 0.72],
            ["i", "ih", 0.55],
            ["u", "ou", 0.55],
            ["e", "ee", 0.62],
            ["o", "oh", 0.68],
        ] as const;
        const frameMs = 1000 / 60;
        let nowMs = 0;
        const previousWeights = new Map<VRMExpressionPresetName, number>(
            MOUTH_PRESETS.map((preset) => [preset, 0]),
        );
        const previousDeltas = new Map<VRMExpressionPresetName, number>(
            MOUTH_PRESETS.map((preset) => [preset, 0]),
        );
        let maxAbsoluteSecondDifference = 0;

        for (let index = 0; index < moras.length; index++) {
            const [vowel, preset, peak] = moras[index];
            const speech = {
                ...createDefaultBehaviorAiSpeechSnapshot(),
                isSpeaking: true,
                currentMoraId: index + 1,
                currentVowel: vowel,
                currentLengthSeconds: 0.14,
            };
            let observedPeak = 0;
            const moraEndMs = (index + 1) * 140;
            while (nowMs < moraEndMs) {
                controller.update(createSnapshot(nowMs, speech, "chat"));
                observedPeak = Math.max(observedPeak, values.get(preset) ?? 0);
                for (const key of MOUTH_PRESETS) {
                    const current = values.get(key) ?? 0;
                    const delta = current - (previousWeights.get(key) ?? 0);
                    const absoluteSecondDifference = Math.abs(
                        delta - (previousDeltas.get(key) ?? 0),
                    );
                    maxAbsoluteSecondDifference = Math.max(
                        maxAbsoluteSecondDifference,
                        absoluteSecondDifference,
                    );
                    previousDeltas.set(key, delta);
                    previousWeights.set(key, current);
                }
                nowMs += frameMs;
            }
            expect(observedPeak).toBeGreaterThan(peak * 0.8);
            expect(observedPeak).toBeLessThanOrEqual(peak + 0.02);
            // 境目で口全体がいったん閉じない。
            const totalAtBoundary = MOUTH_PRESETS.reduce(
                (sum, key) => sum + (values.get(key) ?? 0),
                0,
            );
            expect(totalAtBoundary).toBeGreaterThan(peak * 0.65);
        }

        // 毎秒60フレームで、母音ごとの重みの二階差分の絶対値を調べる。時間で割らず、初期の重みと差分は0とする。
        expect(maxAbsoluteSecondDifference).toBeLessThan(0.15);

        // 発話終了後はスナップせず滑らかに閉じ切る。
        controller.update(createSnapshot(nowMs, createDefaultBehaviorAiSpeechSnapshot(), "chat"));
        expect(values.get("oh")).toBeGreaterThan(0.2);
        for (let step = 1; step <= 24; step++) {
            controller.update(
                createSnapshot(
                    nowMs + step * frameMs,
                    createDefaultBehaviorAiSpeechSnapshot(),
                    "chat",
                ),
            );
        }
        expect([...values.values()].every((weight) => weight < 0.01)).toBe(true);
    });

    it("長音を保ち、異なる母音と撥音・未知母音・無音へ現在の口形から移る", () => {
        const { controller, values } = createController();
        function runMora(
            id: number,
            vowel: string,
            startMs: number,
            durationMs: number,
            talkMode: CharacterTalkMode = "sincro",
        ): number[] {
            const history: number[] = [];
            const speech = {
                ...createDefaultBehaviorAiSpeechSnapshot(),
                isSpeaking: true,
                currentMoraId: id,
                currentVowel: vowel,
                currentLengthSeconds: durationMs / 1000,
            };
            for (let t = startMs; t < startMs + durationMs; t += 20) {
                controller.update(createSnapshot(t, speech, talkMode));
                history.push(values.get("oh") ?? 0);
            }
            return history;
        }

        // 長音（o -> O）では境界で閉じず高い開きを保つ。
        runMora(1, "o", 0, 120, "chat");
        const firstEnding = values.get("oh") ?? 0;
        expect(firstEnding).toBeGreaterThan(0.45);
        const continuation = runMora(2, "O", 120, 120, "chat");
        expect(Math.min(...continuation)).toBeGreaterThan(0.45);

        // 異なる母音（o -> u）へは現在重みから滑らかにクロスフェードする。
        const uSpeech = {
            ...createDefaultBehaviorAiSpeechSnapshot(),
            isSpeaking: true,
            currentMoraId: 3,
            currentVowel: "u",
            currentLengthSeconds: 0.14,
        };
        controller.update(createSnapshot(240, uSpeech, "chat"));
        expect(values.get("oh")).toBeGreaterThan(0.2);
        expect(values.get("ou")).toBeGreaterThan(0.05);
        for (let t = 260; t <= 360; t += 20) {
            controller.update(createSnapshot(t, uSpeech, "chat"));
        }
        expect(values.get("oh")).toBeLessThan(0.05);
        expect(values.get("ou")).toBeGreaterThan(0.35);

        // 撥音・休止・未知母音・空文字で滑らかに閉じる。
        let cursor = 380;
        let nextId = 4;
        for (const ending of ["N", "pau", "?", ""]) {
            const aSpeech = {
                ...createDefaultBehaviorAiSpeechSnapshot(),
                isSpeaking: true,
                currentMoraId: nextId++,
                currentVowel: "a",
                currentLengthSeconds: 0.14,
            };
            for (let t = 0; t < 140; t += 20) {
                controller.update(createSnapshot(cursor + t, aSpeech, "chat"));
            }
            expect(values.get("aa")).toBeGreaterThan(0.45);
            cursor += 140;
            const endSpeech = {
                ...createDefaultBehaviorAiSpeechSnapshot(),
                isSpeaking: true,
                currentMoraId: nextId++,
                currentVowel: ending,
                currentLengthSeconds: 0.14,
            };
            for (let t = 0; t < 240; t += 20) {
                controller.update(createSnapshot(cursor + t, endSpeech, "chat"));
            }
            expect([...values.values()].every((value) => value < 0.01)).toBe(true);
            cursor += 240;
        }

        // 発話終了後は sincro のカメラ口形へ復帰する。
        controller.update(createSnapshot(cursor + 20), cameraMouth());
        expect(values.get("aa")).toBe(0.1);
    });

    it("再バッファ後に同じモーラの期限が延びると口形を復帰できる", () => {
        const { controller, values } = createController();
        const baseSpeech = {
            ...createDefaultBehaviorAiSpeechSnapshot(),
            isSpeaking: true,
            currentMoraId: 10,
            currentVowel: "a",
            currentLengthSeconds: 0.2,
            currentMoraDeadlineMs: 200,
        };
        for (let t = 0; t <= 420; t += 20) {
            controller.update(createSnapshot(t, baseSpeech, "chat"));
        }
        // 期限切れ後にいったん閉じる。
        expect(values.get("aa")).toBeLessThan(0.02);

        // 再バッファ後に期限が 560ms まで延長された同じモーラで再び開く。
        const resumedSpeech = { ...baseSpeech, currentMoraDeadlineMs: 560 };
        for (let t = 440; t <= 500; t += 20) {
            controller.update(createSnapshot(t, resumedSpeech, "chat"));
        }
        expect(values.get("aa")).toBeGreaterThan(0.4);
    });

    it("AI 発話中に母音が未着でもカメラ口形へ戻さない", () => {
        const { controller, values } = createController();

        controller.update(
            createSnapshot(0, {
                ...createDefaultBehaviorAiSpeechSnapshot(),
                isSpeaking: true,
            }),
            cameraMouth(),
        );

        expect(Object.fromEntries(values)).toEqual({ aa: 0, ih: 0, ou: 0, oh: 0, ee: 0 });
    });

    it("AI が発話していない間はカメラ口形を適用する", () => {
        const { controller, values } = createController();

        controller.update(createSnapshot(0), cameraMouth());

        expect(Object.fromEntries(values)).toEqual({
            aa: 0.1,
            ih: 0.2,
            ou: 0.3,
            oh: 0.4,
            ee: 0.5,
        });
    });
});

function createController(): {
    controller: FaceMorphController;
    values: Map<VRMExpressionPresetName, number>;
} {
    const values = new Map<VRMExpressionPresetName, number>();
    const expressionManager = {
        getExpression: (preset: VRMExpressionPresetName) =>
            MOUTH_PRESETS.includes(preset) ? {} : undefined,
        setValue: (preset: VRMExpressionPresetName, value: number) => values.set(preset, value),
    } as unknown as VRMExpressionManager;
    return { controller: new FaceMorphController(expressionManager), values };
}

function createSnapshot(
    nowMs: number,
    aiSpeech: CharacterBehaviorAiSpeechSnapshot = createDefaultBehaviorAiSpeechSnapshot(),
    talkMode: CharacterTalkMode = "sincro",
): CharacterBehaviorSnapshot {
    return buildCharacterBehaviorSnapshot({
        talkMode,
        motionPolicy: buildCharacterMotionPolicy({
            talkMode,
            talkModeChangedAtMs: -1000,
            poseMotion: createDefaultBehaviorPoseMotionSnapshot(),
            nowMs,
        }),
        state: "attending",
        previousState: "attending",
        stateChangedAtMs: 0,
        nowMs,
        vad: createDefaultBehaviorVadSnapshot(),
        gaze: createDefaultBehaviorGazeSnapshot(),
        faceMotion: {
            ...createDefaultFaceMotionSnapshot(),
            trackingEnabled: true,
            detected: true,
            confidence: 1,
        },
        poseMotion: createDefaultBehaviorPoseMotionSnapshot(),
        aiSpeech,
    });
}

function cameraMouth(): SincroFaceRetargetFrame {
    return {
        active: true,
        confidence: 1,
        head: {
            upperChest: { x: 0, y: 0, z: 0 },
            neck: { x: 0, y: 0, z: 0 },
            head: { x: 0, y: 0, z: 0 },
        },
        expressions: {
            blink: 0,
            blinkLeft: 0,
            blinkRight: 0,
            lookLeft: 0,
            lookRight: 0,
            lookUp: 0,
            lookDown: 0,
            aa: 0.1,
            ih: 0.2,
            ou: 0.3,
            oh: 0.4,
            ee: 0.5,
        },
    };
}

it("翻訳時はカメラの口形より受信音声を優先し無音時に閉口する", () => {
    const { controller, values } = createController();
    const snapshot = createSnapshot(1000, createDefaultBehaviorAiSpeechSnapshot(), "translate");
    expect(snapshot.motionPolicy.allowFaceRetarget).toBe(true);
    controller.update(
        {
            ...snapshot,
            audioLipSyncFrame: { aa: 0.8, ih: 0.1, ou: 0, ee: 0, oh: 0, volume: 1, speaking: true },
        },
        cameraMouth(),
    );
    expect(values.get("aa")).toBe(0.8);
    expect(values.get("ee")).toBe(0);
    controller.update(snapshot, cameraMouth());
    expect(values.get("aa")).toBe(0);
    expect(values.get("ee")).toBe(0);
});

it("chatとsincroでは音声解析値が既存のモーラ口形を上書きしない", () => {
    for (const mode of ["chat", "sincro"]) {
        const { controller, values } = createController();
        const speech = {
            ...createDefaultBehaviorAiSpeechSnapshot(),
            isSpeaking: true,
            currentMoraId: 1,
            currentVowel: "A",
            currentLengthSeconds: 0.1,
        };
        const frame = { aa: 0, ih: 1, ou: 0, ee: 0, oh: 0, volume: 1, speaking: true };
        const talkMode = mode === "chat" ? "chat" : "sincro";
        controller.update({ ...createSnapshot(0, speech, talkMode), audioLipSyncFrame: frame });
        controller.update({ ...createSnapshot(50, speech, talkMode), audioLipSyncFrame: frame });
        expect(values.get("aa")).toBeGreaterThan(0);
        expect(values.get("ih")).toBe(0);
    }
});
