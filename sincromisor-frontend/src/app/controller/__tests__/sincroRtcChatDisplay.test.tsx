import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ChatMessageService } from "../../../features/conversation/chat/model/chatMessageService";
import { ConversationHistoryView } from "../../../features/conversation/chat/react/conversationHistoryView";
import { SincroChatView } from "../../../features/conversation/chat/react/sincroChatView";
import { TalkManager } from "../../../features/conversation/talk/talkManager";
import type { ChatMessage } from "../../../features/rtc/rtcMessage";
import { SincroRtcSessionController } from "../sincroRtcSessionController";

const client = vi.hoisted(() => ({
    textChannelCallback: (_message: ChatMessage) => {},
}));
vi.mock("../../../features/rtc/rtcTalkClient", () => ({
    RTCTalkClient: class {
        start = vi.fn();
        stop = vi.fn();
        setMute = vi.fn();
        set textChannelCallback(receive: (message: ChatMessage) => void) {
            client.textChannelCallback = receive;
        }
    },
}));
vi.mock("../activeSincroAppController", () => ({
    getActiveSincroAppController: () => ({ chat: ChatMessageService.getService() }),
}));
afterEach(() => vi.unstubAllGlobals());

it("接続モードに応じて認識中から吹き出しを選び、履歴にも同じ件数を表示する", async () => {
    vi.stubGlobal("MediaStreamTrack", class {});
    const manager = TalkManager.getManager();
    const controller = new SincroRtcSessionController({ setLocalAudioTrack: vi.fn() }, manager, {
        getConfig: async () => ({
            authMode: "disabled",
            offerURL: "/offer",
            candidateURL: "/candidate",
            iceServers: [],
            conversationModes: ["chat", "sincro"],
        }),
    });
    const raw = vi.fn();
    const unsubscribe = manager.subscribe(raw);
    const track = new MediaStreamTrack();
    const partial = {
        message_type: "user",
        message_id: "recognition",
        speech_id: 1,
        speaker_id: "user",
        speaker_name: "User",
        message: "認識途中",
        created_at: 1,
    };
    const final = { ...partial, message: "確定した認識文" };
    const reply = {
        ...final,
        message_type: "system",
        message_id: "reply",
        speaker_id: "system",
        speaker_name: "話すキャラクター",
        message: "最後のせりふ",
    };
    const chat = () => renderToStaticMarkup(<SincroChatView />);
    const history = () => renderToStaticMarkup(<ConversationHistoryView isVisible />);

    await controller.start(track, "sincro");
    client.textChannelCallback(partial);
    expect(raw).toHaveBeenLastCalledWith({ type: "text_channel_message", message: partial });
    expect(chat()).toContain("Glorious AI");
    expect(chat()).toContain("icon-system.webp");
    expect(chat()).toContain("認識途中");
    expect(chat()).not.toContain("sincroUserMessage");
    client.textChannelCallback(final);
    expect(chat()).toContain("確定した認識文");
    expect(chat()).not.toContain("認識途中");
    client.textChannelCallback(reply);
    for (const markup of [chat(), history()]) {
        expect(markup.match(/<article /g)).toHaveLength(1);
        expect(markup).toContain("話すキャラクター");
        expect(markup).toContain("最後のせりふ");
        expect(markup).not.toContain("確定した認識文");
    }
    await controller.start(track, "chat");
    client.textChannelCallback(partial);
    expect(chat()).toContain("sincroUserMessage");
    expect(chat()).toContain("認識途中");
    client.textChannelCallback(final);
    client.textChannelCallback(reply);
    for (const markup of [chat(), history()]) {
        expect(markup.match(/<article /g)).toHaveLength(3);
        expect(markup.match(/sincroUserMessage/g)).toHaveLength(1);
        expect(markup.match(/sincroSystemMessage/g)).toHaveLength(2);
        expect(markup).toContain("確定した認識文");
        expect(markup).not.toContain("認識途中");
    }
    unsubscribe();
    controller.stop();
});
