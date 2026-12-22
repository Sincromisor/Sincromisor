/**
 * motion-debug のライブ・リプレイ間で共有する派生レイヤー状態
 * （canonical / temporal / intent / postProcessing / canonicalReliabilityInput）を保持・更新する。
 *
 * 保存済み canonical / temporal / postProcessing スロットが不正な場合は全体を失敗させず、
 * `parseStatus: "invalid"` と生値をビューアへ渡す。スロットが無い旧ログでは再計算して補完する。
 */
import {
    type CanonicalUpperBodyState,
    parseCanonicalUpperBodyState,
} from "../../character/canonical/canonicalUpperBodyState";
import type { MotionReplayApplyContext } from "../../character/motionEvaluation/motionReplayPlayer";
import type { MotionIntentState } from "../../character/motionIntent/motionIntentState";
import { parseMotionPostProcessingResult } from "../../character/motionPostProcessing/motionPostProcessingState";
import type { ReliabilityMap } from "../../character/reliability/reliabilityMap";
import { SincroMotionComputation } from "../../character/runtime/sincroMotionComputation";
import {
    parseTemporalUpperBodyState,
    type TemporalUpperBodyState,
} from "../../character/temporal/temporalUpperBodyState";
import {
    type SincroGestureMotionSnapshot,
    toGestureIntentObservation,
} from "../../features/gaze/gestureTracking/sincroGestureMotionSnapshot";
import type { SincroHandMotionSnapshot } from "../../features/gaze/handTracking/sincroHandMotionSnapshot";
import type { SincroPoseMotionSnapshot } from "../../features/gaze/poseTracking/sincroPoseMotionSnapshot";
import {
    createMotionDebugCanonicalReliabilityInput,
    createMotionDebugCanonicalState,
} from "./motionDebugCanonicalState";
import type { MotionDebugTrackerBridge } from "./motionDebugTrackerBridge";
import type { MotionDebugSnapshot } from "./types";

/** ビューア向けスナップショットへ合成する派生レイヤー一式。 */
export type MotionDebugDerivedLayerSnapshot = Pick<
    MotionDebugSnapshot,
    "canonical" | "temporal" | "intent" | "postProcessing" | "canonicalReliabilityInput"
>;

/** ライブフレームから派生レイヤー状態を一括反映するための入力。 */
export type MotionDebugLiveDerivedFrame = {
    canonical?: CanonicalUpperBodyState;
    reliability?: ReliabilityMap;
    temporal?: TemporalUpperBodyState;
    intent?: MotionIntentState;
    postProcessing?: MotionDebugSnapshot["postProcessing"];
};

/** ライブ更新とリプレイ適用の双方から参照・更新される派生レイヤー状態ストア。 */
export class MotionDebugDerivedLayerStore {
    private readonly computation = new SincroMotionComputation();
    private latestCanonical?: MotionDebugSnapshot["canonical"];
    private latestTemporal?: MotionDebugSnapshot["temporal"];
    private latestIntent?: MotionIntentState;
    private latestPostProcessing?: MotionDebugSnapshot["postProcessing"];
    private latestCanonicalReliabilityInput?: MotionDebugSnapshot["canonicalReliabilityInput"];

    /** ライブ推論パイプラインで確定した最新の派生レイヤー一式を反映する。 */
    setLiveFrame(frame: MotionDebugLiveDerivedFrame): void {
        this.latestCanonical = frame.canonical;
        this.latestCanonicalReliabilityInput = createMotionDebugCanonicalReliabilityInput(
            frame.reliability,
        );
        this.latestTemporal = frame.temporal;
        this.latestIntent = frame.intent;
        this.latestPostProcessing = frame.postProcessing;
    }

    resetCanonical(): void {
        this.latestCanonical = undefined;
        this.latestCanonicalReliabilityInput = undefined;
    }

    /** 再生専用の共通推定と表示用派生値を破棄し、ライブの推定器とは共有しない。 */
    resetTemporal(): void {
        this.latestTemporal = undefined;
        this.latestIntent = undefined;
        this.latestPostProcessing = undefined;
        this.computation.reset();
    }

    setCanonicalState(state: MotionDebugSnapshot["canonical"]): void {
        this.latestCanonical = state;
    }

    setCanonicalReliabilityInput(state: MotionDebugSnapshot["canonicalReliabilityInput"]): void {
        this.latestCanonicalReliabilityInput = state;
    }

    setTemporalState(state: MotionDebugSnapshot["temporal"]): void {
        this.latestTemporal = state;
    }

    setIntentState(state: MotionIntentState | undefined): void {
        this.latestIntent = state;
    }

    setPostProcessingState(state: MotionDebugSnapshot["postProcessing"]): void {
        this.latestPostProcessing = state;
    }

    /** ビューア向けスナップショットへ合成する派生レイヤー状態を返す。 */
    snapshotState(): MotionDebugDerivedLayerSnapshot {
        return {
            canonical: this.latestCanonical,
            temporal: this.latestTemporal,
            intent: this.latestIntent,
            postProcessing: this.latestPostProcessing,
            canonicalReliabilityInput: this.latestCanonicalReliabilityInput,
        };
    }

    /** Temporal / intent 再計算に使える valid canonical だけを返す。 */
    latestValidCanonical(): CanonicalUpperBodyState | undefined {
        const canonical = this.latestCanonical;
        if (canonical === undefined || "parseStatus" in canonical) {
            return undefined;
        }
        return canonical;
    }

    /** 後段パイプラインへ渡せる valid temporal だけを返す。 */
    latestValidTemporal(): TemporalUpperBodyState | undefined {
        const temporal = this.latestTemporal;
        if (temporal === undefined || "parseStatus" in temporal) {
            return undefined;
        }
        return temporal;
    }

    /** 後段パイプラインへ渡せる最新の intent 状態を返す。 */
    latestIntentState(): MotionIntentState | undefined {
        return this.latestIntent;
    }

    /** リプレイの 1 フレームに対する canonical・temporal・intent・postProcessing を順に更新する。 */
    updateFromReplayFrame(params: {
        snapshot: SincroPoseMotionSnapshot;
        context: MotionReplayApplyContext;
        gesture: SincroGestureMotionSnapshot | undefined;
        recompute: boolean;
        tracker: MotionDebugTrackerBridge;
    }): void {
        const { snapshot, context, gesture, recompute, tracker } = params;
        this.updateReplayCanonical(snapshot, context, recompute, tracker);
        this.updateReplayTemporal(context, recompute, tracker);
        this.updateReplayIntent(context, gesture, tracker);
        this.updateReplayPostProcessing(context, recompute);
    }

    /** 保存値を検証して採用し、項目自体が無い旧ログだけ共通計算で補完する。 */
    private updateReplayCanonical(
        snapshot: SincroPoseMotionSnapshot,
        context: MotionReplayApplyContext,
        recompute: boolean,
        tracker: MotionDebugTrackerBridge,
    ): void {
        const reliability = tracker.latestValidReliability();
        if (!recompute && context.frame.canonical !== undefined) {
            const parsed = parseCanonicalUpperBodyState(context.frame.canonical);
            this.latestCanonical = parsed.ok
                ? parsed.state
                : {
                      parseStatus: "invalid",
                      errors: parsed.errors,
                      raw: context.frame.canonical,
                  };
            this.latestCanonicalReliabilityInput =
                createMotionDebugCanonicalReliabilityInput(reliability);
            return;
        }
        this.latestCanonical = createMotionDebugCanonicalState({
            pose: snapshot,
            face: tracker.snapshotState().face,
            previous: this.latestValidCanonical(),
            mediaTimeMs: context.mediaTimeMs,
            reliability,
        });
        this.latestCanonicalReliabilityInput =
            createMotionDebugCanonicalReliabilityInput(reliability);
    }

    /** 有効な保存値は推定器を進めず採用する。無効値を再計算で隠さない。 */
    private updateReplayTemporal(
        context: MotionReplayApplyContext,
        recompute: boolean,
        tracker: MotionDebugTrackerBridge,
    ): void {
        if (!recompute && context.frame.temporal !== undefined) {
            const parsed = parseTemporalUpperBodyState(context.frame.temporal);
            this.latestTemporal = parsed.ok
                ? parsed.state
                : { parseStatus: "invalid", errors: parsed.errors, raw: context.frame.temporal };
            return;
        }
        const canonical = this.latestValidCanonical();
        this.latestTemporal =
            canonical === undefined
                ? undefined
                : this.computation.updateTemporal({
                      canonical,
                      reliability: tracker.latestValidReliability(),
                      mediaTimeMs: context.mediaTimeMs,
                  });
    }

    /**
     * replay-derived intent は同 frame で再構成した normalized Gesture snapshot だけを入力にする。
     * raw category と saved `frame.intent` は補完に使わず、missing / lost Gesture は既存 adapter が
     * `undefined` へ落とすため追加 warning を生成しない。
     */
    updateReplayIntent(
        context: MotionReplayApplyContext,
        gesture: SincroGestureMotionSnapshot | undefined,
        tracker: {
            latestValidReliability: () => ReliabilityMap | undefined;
            snapshotState: () => { hand?: SincroHandMotionSnapshot };
        },
    ): void {
        const temporal = this.latestValidTemporal();
        if (temporal === undefined) {
            this.latestIntent = undefined;
            return;
        }
        this.latestIntent = this.computation.updateIntent({
            temporal,
            reliability: tracker.latestValidReliability(),
            hand: tracker.snapshotState().hand,
            gesture: gesture === undefined ? undefined : toGestureIntentObservation(gesture),
            mediaTimeMs: context.mediaTimeMs,
        });
    }

    /** 後処理は保存値の表示専用とし、欠損時も新たな結果を合成しない。 */
    private updateReplayPostProcessing(
        context: MotionReplayApplyContext,
        recompute: boolean,
    ): void {
        if (!recompute && context.frame.postProcessing !== undefined) {
            const parsed = parseMotionPostProcessingResult(context.frame.postProcessing);
            this.latestPostProcessing = parsed.ok
                ? parsed.result
                : {
                      parseStatus: "invalid",
                      errors: parsed.errors,
                      raw: context.frame.postProcessing,
                  };
            return;
        }
        this.latestPostProcessing = undefined;
    }
}
