import { useEffect, useState } from "react";
import { loadTranslateVoiceSample } from "./translateVoiceSampleStore";

const listeners = new Set<() => void>();

/** 見本の変更を起動前・常設設定の開始条件へ伝える。 */
export function notifyTranslateVoiceChanged(): void {
    for (const listener of listeners) listener();
}

/** カスタム見本の読み込み中も開始を抑止する。 */
export function useTranslateVoiceAvailability(required: boolean): boolean {
    const [available, setAvailable] = useState(false);
    useEffect(() => {
        if (!required) return;
        let generation = 0;
        const refresh = () => {
            const current = ++generation;
            setAvailable(false);
            void loadTranslateVoiceSample().then((sample) => {
                if (current === generation) setAvailable(sample !== undefined);
            });
        };
        listeners.add(refresh);
        refresh();
        return () => {
            generation++;
            listeners.delete(refresh);
        };
    }, [required]);
    return !required || available;
}
