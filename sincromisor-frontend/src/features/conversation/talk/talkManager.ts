import { frontendLogger } from "../../../shared/logging/appLogger";
import { DebugConsoleManager } from "../../debug/model/debugConsoleManager";
import type {
    ChatMessage,
    SpeechCancelledMessage,
    TelopChannelMessage,
    TelopPayload,
} from "../../rtc/rtcMessage";
import type { TranslateEvent } from "../../translate/translateTypes";
import { ChatMessageService } from "../chat/model/chatMessageService";
import type { CurrentMora, TalkManagerEvent, TelopTextSegment } from "./talkManagerTypes";
import { TalkTelopSegmentBuffer } from "./talkTelopSegmentBuffer";
import {
    type TranslateConversationSnapshot,
    TranslateConversationState,
} from "./translateConversationState";

export type { CurrentMora, TalkManagerEvent, TelopTextSegment } from "./talkManagerTypes";

/** text_ch / telop_ch の受信結果を履歴・口形同期とReact購読へ橋渡しする。 */
export class TalkManager {
    private static instance: TalkManager;
    private readonly chatMessageService: ChatMessageService;
    private readonly debugConsoleManager: DebugConsoleManager;
    private readonly telopSegmentBuffer = new TalkTelopSegmentBuffer();
    // 非順序の区間通知は最後に表示した位置だけで重複と遅着を除く。
    private lastSegment?: { speechId: number; timestamp: number };
    private currentTelopChannelMessage: CurrentMora | undefined;
    // Barge-in等で中断された発話IDをセッション内で記憶し、非順序telop_chの遅着で口形・テロップが復活するのを防ぐ。
    private cancelledSpeechIds: number[] = [];
    private readonly translateListeners = new Set<
        (event: TranslateEvent, snapshot: TranslateConversationSnapshot) => void
    >();
    private readonly translateState = new TranslateConversationState();
    private sessionGeneration = 0;
    private moraID: number = 0;
    private readonly listeners = new Set<(event: TalkManagerEvent) => void>();

    /** 受信側と画面側で共有する会話状態を返す。 */
    static getManager(): TalkManager {
        if (!TalkManager.instance) {
            TalkManager.instance = new TalkManager();
        }
        return TalkManager.instance;
    }

    private constructor() {
        this.chatMessageService = ChatMessageService.getService();
        this.debugConsoleManager = DebugConsoleManager.getManager();
    }

    /** 受信後の通知を購読し、返された関数で解除する。 */
    subscribe(listener: (event: TalkManagerEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** React取り付け前の文字列も含め、発話単位の件数制限付き履歴を返す。 */
    getTelopTextSegmentsSnapshot(): TelopTextSegment[] {
        return this.telopSegmentBuffer.snapshot();
    }

    /** 接続モードに沿って履歴を更新し、キャラクター動作と診断には元の受信内容を通知する。 */
    addTextChannelMessage(msg: ChatMessage, talkMode: string): void {
        if (msg.message_type === "system" && this.isSpeechCancelled(msg.speech_id)) {
            return;
        }
        frontendLogger.debug("Text channel message received.", {
            messageId: msg.message_id,
            messageType: msg.message_type,
            speechId: msg.speech_id,
            textLength: msg.message.length,
        });
        if (msg.message_type === "system") {
            // text_chの生JSONと別に、表情ヒントの有無だけを見やすく出す。
            // 現場で「LLMは^Nを返しているのに表情が変わらない」事象の切り分け用。
            this.debugConsoleManager.addTextChannelLog(
                `[emotion] recv message_id=${msg.message_id} speech_id=${msg.speech_id} expression_code=${msg.expression_code ?? "none"} text_len=${msg.message.length}\n`,
            );
        }
        if (talkMode === "sincro") {
            this.chatMessageService.writeSincroMessage(msg, this.sessionGeneration);
        } else {
            this.chatMessageService.writeMessage(msg);
        }
        this.emitEvent({ type: "text_channel_message", message: msg });
    }

    /** 新規接続・セッション置換で口形を終了し、吹き出しとテロップの発話番号を新しい世代で扱う。 */
    beginSession(): void {
        this.sessionGeneration += 1;
        this.lastSegment = undefined;
        this.translateState.reset();
        this.currentTelopChannelMessage = undefined;
        this.cancelledSpeechIds = [];
        this.emitEvent({ type: "session_started", generation: this.sessionGeneration });
    }

    /** 発話取消通知を受け、対象発話の現在モーラを即時終了して以降の遅着イベントを遮断する。 */
    cancelSpeech(speechId: number, reason: SpeechCancelledMessage["reason"]): void {
        this.recordCancelledSpeechId(speechId);
        if (this.currentTelopChannelMessage?.mora.speech_id === speechId) {
            this.currentTelopChannelMessage = undefined;
        }
        this.emitEvent({ type: "speech_cancelled", speechId, reason });
    }

    /** 翻訳イベントと更新済み状態を購読する。 */
    subscribeTranslate(
        listener: (event: TranslateEvent, snapshot: TranslateConversationSnapshot) => void,
    ): () => void {
        this.translateListeners.add(listener);
        return () => {
            this.translateListeners.delete(listener);
        };
    }

    /** 翻訳の最新状態を画面へ返す。 */
    getTranslateSnapshot(): TranslateConversationSnapshot {
        return this.translateState.snapshot();
    }

    /** 訳文を履歴とテロップへ同じ増分で反映し、状態変更を購読者へ通知する。 */
    addTranslateEvent(event: TranslateEvent): void {
        const increment = this.translateState.accept(event);
        const snapshot = this.translateState.snapshot();
        if (increment !== undefined) {
            this.telopSegmentBuffer.appendChar(this.sessionGeneration, 0, increment);
            this.chatMessageService.writeTranslateMessage(snapshot.text, this.sessionGeneration);
        }
        for (const listener of this.translateListeners) listener(event, snapshot);
    }

    /** telop_chの受信から口形同期と件数制限付き文字列を更新し、全文保持せず購読者へ通知する。 */
    addTelopChannelMessage(msg: TelopPayload): void {
        if (this.isSpeechCancelled(msg.speech_id)) {
            return;
        }
        if ("type" in msg) {
            const last = this.lastSegment;
            if (
                last &&
                (msg.speech_id < last.speechId ||
                    (msg.speech_id === last.speechId && msg.timestamp <= last.timestamp))
            )
                return;
            this.lastSegment = { speechId: msg.speech_id, timestamp: msg.timestamp };
            this.addTelopChar(msg.speech_id, msg.message);
        } else if (msg.new_text) {
            frontendLogger.debug("Telop channel segment received.", {
                speechId: msg.speech_id,
                textLength: msg.text.length,
                durationMs: msg.length * 1000,
            });
            this.currentTelopChannelMessage = {
                moraID: this.moraID,
                mora: msg,
                msec: msg.length * 1000,
                endTime: performance.now() + msg.length * 1000,
            };
            this.moraID += 1;
            this.addTelopChar(msg.speech_id, msg.text);
        } else {
            this.refreshMoraDeadline(msg);
        }
        this.emitEvent({ type: "telop_channel_message", message: msg });
    }

    /** 再生期限内の口形情報を返す。期限はperformance.now()と同じミリ秒基準で判定する。 */
    currentMora(): CurrentMora | undefined {
        if (!this.currentTelopChannelMessage) {
            return undefined;
        }
        if (this.currentTelopChannelMessage.endTime < performance.now()) {
            // 再バッファ後の同じモーラを識別できるよう、最後の1件は期限後も保持する。
            return undefined;
        }
        return this.currentTelopChannelMessage;
    }

    /** 音声位置から残り時間を更新し、再開したモーラの口形だけを復帰させる。文字は追加しない。 */
    private refreshMoraDeadline(msg: TelopChannelMessage): void {
        const current = this.currentTelopChannelMessage;
        if (
            !current ||
            current.mora.speech_id !== msg.speech_id ||
            current.mora.text !== msg.text ||
            current.mora.vowel !== msg.vowel
        ) {
            return;
        }
        const elapsed = msg.timestamp - current.mora.timestamp;
        if (elapsed < 0 || elapsed >= current.mora.length) {
            return;
        }
        current.endTime = performance.now() + (current.mora.length - elapsed) * 1000;
    }

    // 空文字のモーラは空白として残し、React表示用の発話単位履歴へ加える。
    private addTelopChar(speech_id: number, char: string): void {
        const normalizedChar = char === "" ? " " : char;
        this.telopSegmentBuffer.appendChar(this.sessionGeneration, speech_id, normalizedChar);
    }

    private isSpeechCancelled(speechId: number): boolean {
        return this.cancelledSpeechIds.includes(speechId);
    }

    private recordCancelledSpeechId(speechId: number): void {
        if (this.cancelledSpeechIds.includes(speechId)) {
            return;
        }
        this.cancelledSpeechIds.push(speechId);
        if (this.cancelledSpeechIds.length > 64) {
            this.cancelledSpeechIds.shift();
        }
    }

    // AppController が購読し、Control Panel / Telop React UI へ再配信するための通知。
    private emitEvent(event: TalkManagerEvent): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }
}
