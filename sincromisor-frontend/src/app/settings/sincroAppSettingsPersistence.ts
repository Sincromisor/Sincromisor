import type { z } from "zod";
import { frontendLogger } from "../../shared/logging/appLogger";
import {
    readUserStorageResetGeneration,
    type UserStorageResetGeneration,
    userStorageResetKey,
    withUserStorageLock,
} from "../../shared/storage/userStorageReset";
import type { SincroAppSettingsSnapshot } from "../controller/sincroAppTypes";
import {
    type AudioTuningChanges,
    applySettingsChanges,
    documentSchema,
    gazePatchSchema,
    mergeSettingsChanges,
    type SettingsChanges,
    type SettingsDocument,
    settingsSchema,
} from "./sincroAppSettingsDocument";
import type { SincroAudioTuning } from "./sincroAudioTuningSchema";
import { sincroPoseTuningSchema } from "./sincroTrackingTuningSchema";

/** URL表記に依存しない、共通枠組みを使うページの保存単位。 */
export type SincroSettingsPage = "simple-vrm" | "vrm360" | "looking-glass-vrm";
export const sincroSettingsPages: readonly SincroSettingsPage[] = [
    "simple-vrm",
    "vrm360",
    "looking-glass-vrm",
];

/** 形式の版はJSON内に置き、初期化時は未対応形式も同じ所有キーで削除する。 */
export function sincroSettingsStorageKey(page: SincroSettingsPage): string {
    return `sincromisor:settings:${page}`;
}

/** 壊れたJSONと未対応の版は空の文書として復元し、ストレージ拒否は呼び出し元へ返す。 */
function readDocument(page: SincroSettingsPage): SettingsDocument {
    const raw = window.localStorage.getItem(sincroSettingsStorageKey(page));
    try {
        const parsed = documentSchema.safeParse(raw === null ? undefined : JSON.parse(raw));
        return parsed.success ? parsed.data : { version: 1, settings: {} };
    } catch (error) {
        frontendLogger.warn("Failed to parse stored settings.", { error });
        return { version: 1, settings: {} };
    }
}

/** 復元用の設定と未保存の操作を保持し、最新の保存文書へ操作だけを反映する。 */
export class SincroAppSettingsPersistence {
    private static writesStopped = false;
    private static readonly stopListeners = new Set<() => void>();
    private readonly listeners = new Set<() => void>();
    private failed = false;
    private restored: SettingsDocument = { version: 1, settings: {} };
    private generation: UserStorageResetGeneration = null;
    private restoredGeneration: UserStorageResetGeneration = null;
    // 入力の連打や保存失敗でも、項目ごとの最新の差分だけを保持する。
    private pending?: { generation: UserStorageResetGeneration; changes: SettingsChanges };

    constructor(private readonly page: SincroSettingsPage) {}

    /** 初期化を操作したタブでは再読込まで保存を止め、未保存の表示も解除する。 */
    static stopSaving(): void {
        SincroAppSettingsPersistence.writesStopped = true;
        for (const listener of SincroAppSettingsPersistence.stopListeners) listener();
    }

    /** 適用済みの利用者操作を保存できなかったかを返す。 */
    hasUnsavedChanges = (): boolean => !SincroAppSettingsPersistence.writesStopped && this.failed;

    /** 書込み結果と別タブの初期化を購読し、古い世代の未保存入力を再試行から外す。 */
    subscribe = (listener: () => void): (() => void) => {
        if (!this.listeners.size) window.addEventListener?.("storage", this.onStorageReset);
        this.listeners.add(listener);
        SincroAppSettingsPersistence.stopListeners.add(listener);
        return () => {
            this.listeners.delete(listener);
            SincroAppSettingsPersistence.stopListeners.delete(listener);
            if (!this.listeners.size) window.removeEventListener?.("storage", this.onStorageReset);
        };
    };

    /** 失敗した操作を最新の保存文書に重ね直す。 */
    retry(): void {
        if (this.hasUnsavedChanges()) this.flush();
    }

    /** 読み取り失敗は起動を妨げず、共通・ページ既定値へ戻す。 */
    load(): Partial<SincroAppSettingsSnapshot> {
        try {
            this.generation = readUserStorageResetGeneration();
            this.restoredGeneration = this.generation;
            this.restored = readDocument(this.page);
        } catch (error) {
            this.restored = { version: 1, settings: {} };
            frontendLogger.warn("Failed to load settings.", { error });
        }
        // 未指定とブラウザー既定への明示復帰を区別するため、保存形式だけnullを使う。
        const { audioInputDeviceId, videoInputDeviceId, ...remaining } = this.restored.settings;
        return {
            ...Object.fromEntries(
                Object.entries(remaining).filter(([, value]) => value !== undefined),
            ),
            ...(audioInputDeviceId !== undefined
                ? { audioInputDeviceId: audioInputDeviceId ?? undefined }
                : {}),
            ...(videoInputDeviceId !== undefined
                ? { videoInputDeviceId: videoInputDeviceId ?? undefined }
                : {}),
        };
    }

    /** 編集した通常設定を保存する。機器のブラウザー既定だけはnullに変換する。 */
    save(partial: Partial<SincroAppSettingsSnapshot>): void {
        const encoded = {
            ...partial,
            ...("audioInputDeviceId" in partial
                ? { audioInputDeviceId: partial.audioInputDeviceId ?? null }
                : {}),
            ...("videoInputDeviceId" in partial
                ? { videoInputDeviceId: partial.videoInputDeviceId ?? null }
                : {}),
        };
        const valid = settingsSchema.parse(encoded);
        this.change({
            settings: Object.fromEntries(
                Object.entries(valid).filter(([, value]) => value !== undefined),
            ),
        });
    }

    /** 通常設定の復元後に音声コールバックから使用する。診断通知のスナップショットは保存しない。 */
    getAudioTuning(): SincroAudioTuning {
        return this.restored.audio ?? {};
    }

    /** 編集項目に加え、同じ初期化世代で操作に伴って調整した値だけを保存する。 */
    saveAudioTuning(partial: AudioTuningChanges, inherited?: AudioTuningChanges): void {
        this.change({ audio: partial }, inherited ? { audio: inherited } : undefined);
    }

    /** 会場プリセットの明示切替では、そのプリセットが所有する個別調整だけを解除する。 */
    clearVenueAudioTuning(): void {
        this.change({
            audio: {
                filterConfig: undefined,
                vadRmsThreshold: undefined,
                peakThreshold: undefined,
            },
        });
    }

    /** シーン生成前に所有モデルへ渡す、検証済みの視線調整を返す。 */
    getGazeTuning() {
        return this.restored.gaze;
    }

    /** 省略された値を除いて、シーン生成前に所有モデルへ渡す姿勢調整を返す。 */
    getPoseTuning(): z.infer<typeof sincroPoseTuningSchema> {
        return Object.fromEntries(
            Object.entries(this.restored.pose ?? {}).filter(([, value]) => value !== undefined),
        );
    }

    /** 操作した視線項目を合成し、未指定の項目には保存済み値または既定値を使う。 */
    saveGazeTuning(config: z.infer<typeof gazePatchSchema>): void {
        this.change({ gaze: gazePatchSchema.parse(config) });
    }

    /** 入力された項目だけを保存し、他の診断操作で通常設定の強度を複製しない。 */
    savePoseTuning(partial: z.infer<typeof sincroPoseTuningSchema>): void {
        const valid = sincroPoseTuningSchema.parse(partial);
        this.change({
            pose: Object.fromEntries(
                Object.entries(valid).filter(([, value]) => value !== undefined),
            ),
        });
    }

    /** 通常強度を利用者が操作した際に、診断側の強度の上書きだけを解除する。 */
    clearPoseIntensity(): void {
        this.change({ pose: { intensityScale: undefined } });
    }

    /** 操作開始時の初期化世代を記録し、ロック待ちの間に初期化された操作を見分ける。 */
    private change(edit: SettingsChanges, inherited?: SettingsChanges): void {
        if (SincroAppSettingsPersistence.writesStopped) return;
        try {
            this.generation = readUserStorageResetGeneration();
        } catch (error) {
            // 読み取りが回復したときに、最後に確認した世代が続いていれば保存を再試行できる。
            frontendLogger.warn("Failed to read settings reset generation.", { error });
        }
        // 操作時と書込み時の世代を照合し、旧画面から引き継いだ値は保存に混ぜない。
        const changes =
            inherited && this.restoredGeneration === this.generation
                ? mergeSettingsChanges(inherited, edit)
                : edit;
        this.restored = applySettingsChanges(
            this.restored,
            inherited ? mergeSettingsChanges(inherited, edit) : edit,
        );
        const pending = this.pending?.generation === this.generation ? this.pending.changes : {};
        this.pending = {
            generation: this.generation,
            changes: mergeSettingsChanges(pending, changes),
        };
        this.flush();
    }

    /** ロック内で保存済み文書を読んでから差分を重ね、初期化前のスナップショットを持ち越さない。 */
    private flush(): void {
        const fail = (error: unknown) => {
            frontendLogger.warn("Failed to save settings.", { error });
            this.failed = this.pending !== undefined;
            this.notify();
        };
        try {
            const writing = withUserStorageLock(() => {
                if (SincroAppSettingsPersistence.writesStopped) return;
                this.discardEarlierChanges(readUserStorageResetGeneration());
                if (this.pending) {
                    const document = applySettingsChanges(
                        readDocument(this.page),
                        this.pending.changes,
                    );
                    window.localStorage.setItem(
                        sincroSettingsStorageKey(this.page),
                        JSON.stringify(document),
                    );
                    this.pending = undefined;
                }
                this.failed = false;
                this.notify();
            });
            void writing?.catch(fail);
        } catch (error) {
            fail(error);
        }
    }

    private readonly onStorageReset = (event: StorageEvent): void => {
        if (event.key !== userStorageResetKey) return;
        try {
            this.discardEarlierChanges(readUserStorageResetGeneration());
        } catch (error) {
            frontendLogger.warn("Failed to observe settings reset.", { error });
        }
        if (!this.pending && this.failed) {
            this.failed = false;
            this.notify();
        }
    };

    private discardEarlierChanges(generation: UserStorageResetGeneration): void {
        this.generation = generation;
        if (this.pending?.generation !== generation) this.pending = undefined;
    }

    private notify(): void {
        for (const listener of this.listeners) listener();
    }
}
