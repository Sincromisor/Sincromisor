import type { TranslateErrorCode, TranslateEvent } from "../../translate/translateTypes";

/** 翻訳セッションの画面向け状態。遅延は話し終え待機中にも独立して変化する。 */
export type TranslateConversationSnapshot = {
    phase: "waiting" | "ready" | "finishing" | "done" | "error";
    late: boolean;
    error?: TranslateErrorCode;
    text: string;
};

/** 順序保証された訳文増分と状態を接続世代内で集約する。 */
export class TranslateConversationState {
    private sequence = 0;
    private value: TranslateConversationSnapshot = { phase: "waiting", late: false, text: "" };

    /** 現在の状態を取得する。 */
    snapshot(): TranslateConversationSnapshot {
        return this.value;
    }

    /** 新規セッションでは採番と状態を初期化する。 */
    reset(): void {
        this.sequence = 0;
        this.value = { phase: "waiting", late: false, text: "" };
    }

    /** 送受信イベントを適用し、受理した増分だけを呼び出し元へ返す。 */
    accept(event: TranslateEvent): string | undefined {
        if (this.value.phase === "done" || this.value.phase === "error") return undefined;
        if (event.type === "translate_text") {
            if (event.sequence <= this.sequence) return undefined;
            this.sequence = event.sequence;
            // 増分は空白を含む原文のまま連結する。日本語にも余分な区切りを挿入しない。
            this.value = { ...this.value, text: this.value.text + event.text };
            return event.text;
        }
        if (event.type === "translate_finish") {
            this.value = { ...this.value, phase: "finishing" };
        } else {
            switch (event.status) {
                case "ready":
                    if (this.value.phase === "waiting")
                        this.value = { ...this.value, phase: "ready" };
                    break;
                case "late":
                    this.value = { ...this.value, late: event.late };
                    break;
                case "done":
                    this.value = { ...this.value, phase: "done", late: false };
                    break;
                case "error":
                    this.value = { ...this.value, phase: "error", late: false, error: event.code };
                    break;
            }
        }
        return undefined;
    }
}
