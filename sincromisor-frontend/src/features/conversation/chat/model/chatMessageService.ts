import { frontendLogger } from "../../../../shared/logging/appLogger";
import { type ChatMessage, ChatMessageBuilder } from "../../../rtc/rtcMessage";

/** 本文と明示的なHTML許可を組にして、履歴と通知で共有する。 */
export type ChatMessageViewRecord = {
    readonly message: Readonly<ChatMessage>;
    readonly renderMode: ChatMessageRenderMode;
};

/** 履歴とアイコンを同じ更新単位で公開し、更新がない間は参照を維持する。 */
export type ChatMessageSnapshot = {
    readonly messages: readonly ChatMessageViewRecord[];
    readonly systemIconUrl: string;
    /** 通常会話の保持上限で消えない、利用者の確認待ちエラー。 */
    readonly importantNotice?: ChatMessageViewRecord;
};

/** 通常文字列と、既存の信頼済みHTMLを区別する。 */
export type ChatMessageRenderMode = "text" | "trusted_html";

/** 履歴更新またはVRM読込後のアイコン変更を画面へ通知する。 */
export type ChatMessageServiceEvent = {
    type: "message" | "system_icon_changed";
    message?: ChatMessage;
    viewRecord?: ChatMessageViewRecord;
    systemIconUrl?: string;
};

/** チャット履歴と通知を保持する。DOM描画はSincroChatViewが担う。 */
export class ChatMessageService {
    private static instance: ChatMessageService;
    private readonly systemUserID: string = "GloriousAI";
    private readonly systemUserName: string = "Glorious AI";
    // モデルの顔アイコンを用意できるまでは、チャットと履歴で既定画像を共有する。
    private snapshot: ChatMessageSnapshot = {
        messages: [],
        systemIconUrl: "../images/icon-system.webp",
    };
    /* 画面上に表示される最大メッセージ数 */
    private readonly maxMessageCount: number = 30;
    private readonly listeners = new Set<(event: ChatMessageServiceEvent) => void>();
    private readonly snapshotListeners = new Set<() => void>();

    /* 同じエラーメッセージが何度も表示されないようにするために使用 */
    lastErrorMessage: string = "";

    /** ページ内で共有する履歴を、React取り付け前から利用できるようにする。 */
    static getService(): ChatMessageService {
        if (!ChatMessageService.instance) {
            ChatMessageService.instance = new ChatMessageService();
        }
        return ChatMessageService.instance;
    }

    private constructor() {}

    /** 以後の変更を購読する。画面の取り外し時に返された関数で解除する。 */
    subscribe(listener: (event: ChatMessageServiceEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** 外部ストア購読向けの読み取り専用値。後続の更新で過去の値を変更しない。 */
    getSnapshot(): ChatMessageSnapshot {
        return this.snapshot;
    }

    /** 状態更新後だけ通知する。購読者は返された関数で自分の購読を解除する。 */
    subscribeSnapshot(listener: () => void): () => void {
        this.snapshotListeners.add(listener);
        return () => {
            this.snapshotListeners.delete(listener);
        };
    }

    /** 同じIDはその位置で更新する。空の利用者認識文は同じIDの暫定表示を取り消す。 */
    writeMessage(cMessage: ChatMessage, isHTML: boolean = false): void {
        if (cMessage.message_type === "user" && cMessage.message === "") {
            this.removeRecognition(cMessage);
            return;
        }
        this.upsertMessageSnapshot(cMessage, isHTML);
        frontendLogger.debug("Chat message render requested.", {
            messageId: cMessage.message_id,
            messageType: cMessage.message_type,
            renderMode: isHTML ? "trusted_html" : "text",
        });
        this.emitMessage(cMessage, isHTML);
    }

    /** 「キャラクターになる」の認識文とせりふを、履歴と新着通知で同じ発話として更新する。 */
    writeSincroMessage(message: ChatMessage, sessionGeneration: number): void {
        if (
            message.speech_id < 0 ||
            (message.message_type !== "user" && message.message_type !== "system")
        ) {
            this.writeMessage(message);
            return;
        }
        // 認識文とせりふで共通の発話番号は接続ごとに再利用されるため、接続世代を表示用IDに含める。
        const recognition = message.message_type === "user";
        const displayMessage = {
            ...message,
            message_id: `sincro-${sessionGeneration}-${message.speech_id}`,
            message_type: "system",
            speaker_id: recognition ? this.systemUserID : message.speaker_id,
            speaker_name: recognition ? this.systemUserName : message.speaker_name,
        };
        if (recognition && message.message === "") {
            this.removeRecognition(displayMessage);
            return;
        }
        this.writeMessage(displayMessage);
    }

    /** 訳文増分を接続世代ごとの履歴として更新する。本文は通常文字列として描画する。 */
    writeTranslateMessage(text: string, sessionGeneration: number): void {
        this.writeMessage({
            ...new ChatMessageBuilder({
                messageType: "system",
                speakerId: "translate",
                speakerName: "翻訳",
                speechId: 0,
                message: text,
            }),
            message_id: `translate-${sessionGeneration}`,
        });
    }

    /** 誰かわからないユーザーのメッセージを出力する。主にデバッグ用。 */
    writeUnknownUserMessage(message: string, isHTML: boolean = false): void {
        const chatMessage: ChatMessage = new ChatMessageBuilder({
            messageType: "user",
            speakerId: "UnknownUser",
            speakerName: "Unknown User",
            speechId: -1,
            message,
        });
        this.writeMessage(chatMessage, isHTML);
    }

    /** システムの返信としてメッセージを出力する。 */
    writeSystemMessage(message: string, isHTML: boolean = false): void {
        const chatMessage: ChatMessage = new ChatMessageBuilder({
            messageType: "system",
            speakerId: this.systemUserID,
            speakerName: this.systemUserName,
            speechId: -1,
            message,
        });
        this.writeMessage(chatMessage, isHTML);
    }

    /** システムのエラーメッセージとしてメッセージを出力する。 */
    writeErrorMessage(message: string, force: boolean = false): void {
        /* 同じエラーメッセージが何度も繰り返されないようにする。 */
        if (!force && this.lastErrorMessage === message) {
            return;
        }
        this.lastErrorMessage = message;
        const chatMessage: ChatMessage = new ChatMessageBuilder({
            messageType: "error",
            speakerId: this.systemUserID,
            speakerName: this.systemUserName,
            speechId: -1,
            message,
        });
        this.writeMessage(chatMessage);
    }

    /** システムのリセットメッセージとしてメッセージを出力する。 */
    writeResetMessage(message: string): void {
        const chatMessage: ChatMessage = new ChatMessageBuilder({
            messageType: "reset",
            speakerId: this.systemUserID,
            speakerName: this.systemUserName,
            speechId: -1,
            message,
        });
        this.writeMessage(chatMessage);
    }

    /** VRM読込後のアイコンを通知し、表示済みのシステムメッセージにも反映する。 */
    setSystemIcon(iconUrl: string): void {
        if (this.snapshot.systemIconUrl === iconUrl) return;
        this.snapshot = { ...this.snapshot, systemIconUrl: iconUrl };
        this.notifySnapshot();
        this.emitSystemIconChanged();
    }

    /** 明示的な確認だけで通知を閉じ、同じ失敗の再発を通知可能に戻す。 */
    dismissImportantNotice(): void {
        if (!this.snapshot.importantNotice) return;
        this.snapshot = { ...this.snapshot, importantNotice: undefined };
        this.lastErrorMessage = "";
        this.notifySnapshot();
    }

    // 履歴に残さず、同じIDの読み上げ待ちにも空本文を通知して取り消す。
    private removeRecognition(message: ChatMessage): void {
        const messages = this.snapshot.messages.filter(
            (record) => record.message.message_id !== message.message_id,
        );
        if (messages.length === this.snapshot.messages.length) return;
        this.snapshot = { ...this.snapshot, messages };
        this.notifySnapshot();
        this.emitMessage(message, false);
    }

    // React描画向けの履歴正本。message_id ベースで更新/新規挿入を行う。
    private upsertMessageSnapshot(message: ChatMessage, isHTML: boolean): void {
        const renderMode: ChatMessageRenderMode = isHTML ? "trusted_html" : "text";
        const messages = this.snapshot.messages;
        const existingIndex = messages.findIndex(
            (m) => m.message.message_id === message.message_id,
        );
        // 呼び出し元による入力の再利用も、発行済み履歴へ波及させない。
        const record = { message: { ...message }, renderMode };
        this.snapshot = {
            ...this.snapshot,
            ...(message.message_type === "error" ? { importantNotice: record } : {}),
            messages:
                existingIndex >= 0
                    ? messages.map((previous, index) =>
                          index === existingIndex ? record : previous,
                      )
                    : [record, ...messages].slice(0, this.maxMessageCount),
        };
        this.notifySnapshot();
    }

    private notifySnapshot(): void {
        for (const listener of this.snapshotListeners) listener();
    }

    // 本文と描画方式を一緒に通知し、履歴からの初期表示と追加更新を一致させる。
    private emitMessage(message: ChatMessage, isHTML: boolean): void {
        const renderMode: ChatMessageRenderMode = isHTML ? "trusted_html" : "text";
        const event: ChatMessageServiceEvent = {
            type: "message",
            message,
            viewRecord: { message, renderMode },
        };
        for (const listener of this.listeners) {
            listener(event);
        }
    }

    // systemアイコン差し替え（VRMサムネイル反映）を React UI にも伝える。
    private emitSystemIconChanged(): void {
        const event: ChatMessageServiceEvent = {
            type: "system_icon_changed",
            systemIconUrl: this.snapshot.systemIconUrl,
        };
        for (const listener of this.listeners) {
            listener(event);
        }
    }
}

declare global {
    var chatMessageService: ChatMessageService | undefined;
}
