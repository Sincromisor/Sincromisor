/** 窓辺の背景・人物・設定プレビューが共有する正時の通知。最後の購読解除で時計を止める。 */
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** 端末時間の正時を返す。繰り返し読み取っても同じ時間帯は同じ値になる。 */
export function localHourStart(): number {
    const now = new Date();
    return (
        now.getTime() - ((now.getMinutes() * 60 + now.getSeconds()) * 1000 + now.getMilliseconds())
    );
}

/** 非表示中は予約を止める。復帰時は端末時計を読み直し、過ぎた時間をまとめて反映する。 */
function refreshClock(): void {
    clearTimeout(timer);
    if (document.hidden) return;
    timer = setTimeout(refreshClock, Math.max(1, localHourStart() + 3_600_000 - Date.now()));
    for (const listener of listeners) listener();
}

/** 自動設定を表示している間だけ、次の時刻境界とタブ復帰を監視する。 */
export function subscribeWindowClock(listener: () => void): () => void {
    if (!listeners.size) {
        document.addEventListener("visibilitychange", refreshClock);
        refreshClock();
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", refreshClock);
    };
}
