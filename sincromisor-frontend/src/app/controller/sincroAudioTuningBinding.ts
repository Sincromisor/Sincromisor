import type { DebugConsoleManager } from "../../features/debug/model/debugConsoleManager";
import type { UserMediaManager } from "../../features/media/userMedia/userMediaManager";
import type { SincroAppSettingsPersistence } from "../settings/sincroAppSettingsPersistence";

/** 利用者が編集したキーに限り、処理側が正規化した値を取り出す。 */
function appliedFields<T extends object>(applied: T, edit: Partial<T>): Partial<T> {
    const result: Partial<T> = {};
    for (const key of Object.keys(edit) as Array<keyof T>) {
        if (edit[key] !== undefined) result[key] = applied[key];
    }
    return result;
}

/** 診断表示を音声処理へ同期し、操作結果だけを保存する。通常設定の復元後に保存先を接続する。 */
export class SincroAudioTuningBinding {
    private persistence?: SincroAppSettingsPersistence;
    private restoring = false;
    constructor(
        private readonly params: {
            debug: DebugConsoleManager;
            media: UserMediaManager;
            clearVenuePreset: () => boolean;
        },
    ) {
        this.syncInitialDebugState();
        const { debug, media } = params;
        debug.setLocalAudioFilterChangeCallback((config) => {
            media.setAudioFilterConfig(config);
            const filters = media.getAudioFilterConfig();
            debug.setLocalAudioFilterConfig(filters);
            const cleared = this.clearVenuePreset();
            const thresholds = media.getManualVadThresholds();
            this.persistence?.saveAudioTuning(
                { filterConfig: appliedFields(filters, config) },
                cleared
                    ? {
                          filterConfig: filters,
                          vadRmsThreshold: thresholds.rmsThreshold,
                          peakThreshold: thresholds.peakThreshold,
                      }
                    : undefined,
            );
        });
        debug.setLocalVadThresholdModeChangeCallback((mode) => {
            media.setVadThresholdMode(mode);
            debug.setLocalVadThresholdMode(media.getVadThresholdMode());
            debug.setLocalVadRmsThreshold(media.getVadThresholds().rmsThreshold);
            this.persistence?.saveAudioTuning({ vadThresholdMode: mode });
        });
        debug.setLocalLearnedVadPerformanceModeChangeCallback((mode) => {
            media.setLearnedVadPerformanceMode(mode);
            debug.setLocalLearnedVadPerformanceMode(mode);
            debug.setLocalLearnedVadTuning(media.getLearnedVadTuning());
            this.persistence?.saveAudioTuning({
                learnedVadPerformanceMode: mode,
                learnedVadTuning: media.getLearnedVadTuning(),
            });
        });
        debug.setLocalLearnedVadTuningChangeCallback((config) => {
            const previousOff = media.getLearnedVadTuning().offThreshold;
            media.setLearnedVadTuning(config);
            const applied = media.getLearnedVadTuning();
            debug.setLocalLearnedVadTuning(applied);
            // ON閾値の変更でOFFも正規化する場合は、付随する変更として保存処理へ渡す。
            this.persistence?.saveAudioTuning(
                { learnedVadTuning: appliedFields(applied, config) },
                applied.offThreshold !== previousOff
                    ? { learnedVadTuning: { offThreshold: applied.offThreshold } }
                    : undefined,
            );
        });
        debug.setLocalLearnedVadStrictModeChangeCallback((enabled) => {
            media.setLearnedVadStrictMode(enabled);
            debug.setLocalLearnedVadStrictMode(media.getLearnedVadStrictMode());
            this.persistence?.saveAudioTuning({ learnedVadStrictMode: enabled });
        });
        debug.setLocalVadRmsThresholdChangeCallback((threshold) => {
            media.setVadThresholds({ rmsThreshold: threshold });
            debug.setLocalVadRmsThreshold(media.getManualVadThresholds().rmsThreshold);
            const cleared = this.clearVenuePreset();
            const thresholds = media.getManualVadThresholds();
            this.persistence?.saveAudioTuning(
                { vadRmsThreshold: thresholds.rmsThreshold },
                cleared
                    ? {
                          filterConfig: media.getAudioFilterConfig(),
                          peakThreshold: thresholds.peakThreshold,
                      }
                    : undefined,
            );
        });
    }

    /** 保存調整を復元する前に、音声処理の既定値を診断表示へ一度同期する。 */
    private syncInitialDebugState(): void {
        const { debug, media } = this.params;
        debug.setLocalAudioFilterConfig(media.getAudioFilterConfig());
        debug.setLocalVadRmsThreshold(media.getVadThresholds().rmsThreshold);
        debug.setLocalVadThresholdMode(media.getVadThresholdMode());
        debug.setLocalLearnedVadTuning(media.getLearnedVadTuning());
        debug.setLocalLearnedVadStrictMode(media.getLearnedVadStrictMode());
        // 学習VADの既定方式はbalanced。保存値は後続のrestoreで重ねる。
        debug.setLocalLearnedVadPerformanceMode("balanced");
    }

    /** プリセット→手動調整→方式の順で既存コールバックを通す。復元そのものは保存や会場解除を起こさない。 */
    restore(persistence: SincroAppSettingsPersistence, venueEnabled: boolean): void {
        const saved = persistence.getAudioTuning();
        const { debug, media } = this.params;
        this.restoring = true;
        try {
            if (saved.learnedVadPerformanceMode !== undefined)
                debug.applyLocalLearnedVadPerformanceMode(saved.learnedVadPerformanceMode);
            if (saved.learnedVadTuning !== undefined)
                debug.applyLocalLearnedVadTuning(saved.learnedVadTuning);
            if (saved.learnedVadStrictMode !== undefined)
                debug.applyLocalLearnedVadStrictMode(saved.learnedVadStrictMode);
            if (!venueEnabled) {
                if (saved.filterConfig !== undefined)
                    debug.applyLocalAudioFilterConfig(saved.filterConfig);
                if (saved.vadRmsThreshold !== undefined)
                    debug.applyLocalVadRmsThreshold(saved.vadRmsThreshold);
                if (saved.peakThreshold !== undefined)
                    media.setVadThresholds({ peakThreshold: saved.peakThreshold });
            }
            if (saved.vadThresholdMode !== undefined)
                debug.applyLocalVadThresholdMode(saved.vadThresholdMode);
        } finally {
            this.restoring = false;
        }
        this.persistence = persistence;
    }

    clearVenueOverrides(): void {
        this.persistence?.clearVenueAudioTuning();
    }

    private clearVenuePreset(): boolean {
        return !this.restoring && this.params.clearVenuePreset();
    }
}
