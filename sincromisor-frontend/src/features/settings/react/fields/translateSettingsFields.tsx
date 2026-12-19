import { useEffect, useId, useState } from "react";
import type { ApplySettingsFn, SincroAppSettingsSnapshot } from "../../../../app/controller";
import { readUserStorageResetGeneration } from "../../../../shared/storage/userStorageReset";
import {
    translateDirectionSchema,
    translateVoicePresetSchema,
} from "../../../translate/translateTypes";
import {
    deleteTranslateVoiceSample,
    loadTranslateVoiceSample,
    saveTranslateVoiceSample,
} from "../../../translate/translateVoiceSampleStore";
import { notifyTranslateVoiceChanged } from "../../../translate/useTranslateVoiceAvailability";
import { convertVoiceSample } from "../../../translate/voiceSampleConverter";

/** 翻訳条件を通常設定へ反映し、見本音声だけを専用保存領域で管理する。 */
export function TranslateSettingsFields({
    settings,
    apply,
}: {
    settings: SincroAppSettingsSnapshot;
    apply: ApplySettingsFn;
}) {
    const id = useId();
    const [saved, setSaved] = useState(false);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");
    useEffect(() => {
        let active = true;
        void loadTranslateVoiceSample().then((sample) => {
            if (active) {
                setSaved(sample !== undefined);
                setBusy(false);
            }
        });
        return () => {
            active = false;
        };
    }, []);
    /** 変換に失敗しても以前の保存済み見本を保持する。 */
    async function changeFile(file: File) {
        setBusy(true);
        setError("");
        try {
            const generation = readUserStorageResetGeneration();
            await saveTranslateVoiceSample(await convertVoiceSample(file), generation);
            setSaved(true);
            notifyTranslateVoiceChanged();
        } catch {
            // ファイル名や音声データを含み得る例外原文の代わりに、再選択・再試行の案内を表示する。
            setError(
                "音声を変換・保存できませんでした。1秒以上の音声ファイルを選び直してください。",
            );
        } finally {
            setBusy(false);
        }
    }
    async function clear() {
        setBusy(true);
        setError("");
        try {
            await deleteTranslateVoiceSample();
            setSaved(false);
            notifyTranslateVoiceChanged();
        } catch {
            // ファイル名や音声データを含み得る例外原文の代わりに、再選択・再試行の案内を表示する。
            setError("見本を削除できませんでした。もう一度お試しください。");
        } finally {
            setBusy(false);
        }
    }
    return (
        <fieldset className="settingsPrimitiveFieldStack">
            <legend>翻訳設定</legend>
            <label htmlFor={`${id}-direction`}>翻訳方向</label>
            <select
                id={`${id}-direction`}
                value={settings.translateDirection}
                onChange={(event) => {
                    const result = translateDirectionSchema.safeParse(event.target.value);
                    if (result.success) apply({ translateDirection: result.data });
                }}
            >
                <option value="ja2en">日本語 → 英語</option>
                <option value="en2ja">英語 → 日本語</option>
                <option value="ja2ja">日本語 → 日本語</option>
                <option value="en2en">英語 → 英語</option>
            </select>
            <label htmlFor={`${id}-voice`}>声色</label>
            <select
                id={`${id}-voice`}
                value={settings.translateVoicePreset}
                onChange={(event) => {
                    const result = translateVoicePresetSchema.safeParse(event.target.value);
                    if (result.success) apply({ translateVoicePreset: result.data });
                }}
            >
                <option value="self">自分の声</option>
                <option value="female">女性の声</option>
                <option value="male">男性の声</option>
                <option value="custom">用意した声</option>
            </select>
            {settings.translateVoicePreset === "custom" && (
                <CustomVoiceSampleField
                    id={id}
                    busy={busy}
                    saved={saved}
                    error={error}
                    changeFile={changeFile}
                    clear={clear}
                />
            )}
        </fieldset>
    );
}

/** 見本の保存・変換状態に応じて入力とクリア操作を表示する。 */
export function CustomVoiceSampleField({
    id,
    busy,
    saved,
    error,
    changeFile,
    clear,
}: {
    id: string;
    busy: boolean;
    saved: boolean;
    error: string;
    changeFile: (file: File) => Promise<void>;
    clear: () => Promise<void>;
}) {
    return (
        <>
            <label htmlFor={`${id}-file`}>声色見本（先頭10秒）</label>
            <input
                id={`${id}-file`}
                type="file"
                accept="audio/*"
                disabled={busy}
                aria-describedby={`${id}-status`}
                aria-invalid={!!error}
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void changeFile(file);
                }}
            />
            <p id={`${id}-status`} role={error ? "alert" : "status"}>
                {error || (busy ? "処理中" : saved ? "保存済み" : "音声ファイルを選んでください。")}
            </p>
            <button type="button" disabled={busy || !saved} onClick={() => void clear()}>
                クリア
            </button>
        </>
    );
}
