import { afterEach, expect, it, vi } from "vitest";
import { parseTelopChannelPayload, type TelopChannelMessage } from "../../../rtc/rtcMessage";
import { TalkManager } from "../talkManager";

afterEach(() => vi.restoreAllMocks());

it("再バッファ後は同じモーラの残り時間だけ口形を戻し、文字とモーラIDを重複させない", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const manager = TalkManager.getManager();
    const message: TelopChannelMessage = {
        speech_id: 41,
        timestamp: 1,
        text: "あ",
        vowel: "a",
        length: 0.2,
        message: "あ",
        new_text: true,
    };
    manager.addTelopChannelMessage(message);
    const moraID = manager.currentMora()?.moraID;
    now.mockReturnValue(300);
    expect(manager.currentMora()).toBeUndefined();
    manager.addTelopChannelMessage({ ...message, timestamp: 1.08, new_text: false });
    expect(manager.currentMora()?.moraID).toBe(moraID);
    expect(manager.currentMora()?.endTime).toBeCloseTo(420);
    expect(manager.getTelopTextSegmentsSnapshot()).toEqual([
        { sessionGeneration: 0, speechId: 41, text: "あ" },
    ]);
    now.mockReturnValue(421);
    expect(manager.currentMora()).toBeUndefined();
    manager.addTelopChannelMessage({ ...message, speech_id: 42, new_text: false });
    manager.addTelopChannelMessage({ ...message, timestamp: 0.9, new_text: false });
    manager.addTelopChannelMessage({ ...message, timestamp: 1.3, new_text: false });
    expect(manager.currentMora()).toBeUndefined();
});

it("新しい接続の同じ発話IDは別行とし、前の口形の期限も継承しない", () => {
    const manager = TalkManager.getManager();
    const message: TelopChannelMessage = {
        speech_id: 1,
        text: "前",
        message: "前",
        new_text: true,
        timestamp: 0,
        length: 1,
        vowel: "e",
    };
    manager.beginSession();
    manager.addTelopChannelMessage(message);
    manager.beginSession();
    manager.addTelopChannelMessage({ ...message, new_text: false });
    expect(manager.currentMora()).toBeUndefined();
    manager.addTelopChannelMessage({ ...message, text: "次" });
    manager.addTelopChannelMessage({ ...message, text: "回" });
    const rows = manager.getTelopTextSegmentsSnapshot().slice(-2);
    expect(rows.map((row) => row.text)).toEqual(["前", "次回"]);
    expect(rows[0].sessionGeneration).not.toBe(rows[1].sessionGeneration);
});

it("区間はモーラを作らず、重複・遅着・取消後の受信を除き、次の接続で同じ番号を使える", () => {
    const manager = TalkManager.getManager();
    manager.beginSession();
    const payload = parseTelopChannelPayload(
        '{"type":"segment","speech_id":7,"timestamp":0.04,"message":"こんにちは。"}',
    );
    const last = () => manager.getTelopTextSegmentsSnapshot().slice(-1)[0]?.text;
    manager.addTelopChannelMessage(payload);
    manager.addTelopChannelMessage(payload);
    manager.addTelopChannelMessage({ ...payload, timestamp: 0 });
    manager.addTelopChannelMessage({ ...payload, timestamp: 0.2, message: "晴れです。" });
    expect(last()).toBe("こんにちは。晴れです。");
    expect(manager.currentMora()).toBeUndefined();
    manager.cancelSpeech(7, "client_cancel");
    manager.addTelopChannelMessage({ ...payload, timestamp: 0.4 });
    expect(last()).toBe("こんにちは。晴れです。");
    manager.beginSession();
    manager.addTelopChannelMessage(payload);
    expect(last()).toBe("こんにちは。");
});
