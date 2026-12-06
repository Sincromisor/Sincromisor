/** 窓辺の背景・人物・設定プレビューが共有する5分境界の通知。最後の購読解除で時計を止める。 */
const listeners = new Set<() => void>();
const slotMinutes = 5;
let timer: ReturnType<typeof setTimeout> | undefined;

/** 一日のキーフレームは整数分で照合し、背景と人物を同じ更新枠へ揃える。 */
export function windowMinuteOfDay(date: Date) {
    const minute = date.getMinutes();
    return date.getHours() * 60 + minute - (minute % slotMinutes);
}

/** 背景と人物の両方で端末時計を同じ5分枠に切り下げる。 */
export function windowClockStart(now = new Date()): number {
    return (
        now.getTime() -
        (((now.getMinutes() % slotMinutes) * 60 + now.getSeconds()) * 1000 + now.getMilliseconds())
    );
}

/** 非表示中は予約を止める。復帰時は端末時計を読み直し、過ぎた時間をまとめて反映する。 */
function refreshClock(): void {
    clearTimeout(timer);
    if (document.hidden) return;
    timer = setTimeout(
        refreshClock,
        Math.max(1, windowClockStart() + slotMinutes * 60_000 - Date.now()),
    );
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
