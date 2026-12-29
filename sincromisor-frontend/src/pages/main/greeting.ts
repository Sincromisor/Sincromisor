import { initMainAuthNavigation } from "./authNav";

/** 端末の現地時刻で、トップの吹き出しと次に挨拶が変わる時刻を決める。 */
function greetingAt(hour: number) {
    if (hour >= 5 && hour < 11) return { text: "おはよう!", nextHour: 11 };
    if (hour >= 11 && hour < 17) return { text: "こんにちは!", nextHour: 17 };
    if (hour >= 17 && hour < 23) return { text: "こんばんは!", nextHour: 23 };
    // 23時台だけは翌日の5時を指定し、日付の繰り上げをDateに任せる。
    return { text: "おやすみ!", nextHour: hour < 5 ? 5 : 24 + 5 };
}

const bubble = document.querySelector(".greeting");
let timer: number | undefined;

/** 次の境界だけを予約する。非表示中は停止し、タブに戻ったときに時刻を読み直す。 */
function refreshGreeting(): void {
    window.clearTimeout(timer);
    if (!bubble || document.hidden) return;

    const now = new Date();
    const { text, nextHour } = greetingAt(now.getHours());
    bubble.textContent = text;
    const next = new Date(now);
    next.setHours(nextHour, 0, 0, 0);
    timer = window.setTimeout(refreshGreeting, next.getTime() - now.getTime());
}

document.addEventListener("visibilitychange", refreshGreeting);
refreshGreeting();
void initMainAuthNavigation();
