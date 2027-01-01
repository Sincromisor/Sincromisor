import { expect, it, vi } from "vitest";
import { ChatMessageService } from "../chatMessageService";

it("更新時だけスナップショットを置き換え、古い履歴・順序・件数・購読解除を保つ", () => {
    const service = ChatMessageService.getService();
    const empty = service.getSnapshot();
    expect(service.getSnapshot()).toBe(empty);
    const listener = vi.fn();
    const stop = service.subscribeSnapshot(listener);
    for (let i = 0; i < 31; i++) service.writeSystemMessage(`履歴${i}`);
    const before = service.getSnapshot();
    expect(before.messages).toHaveLength(30);
    expect(empty.messages).toHaveLength(0);
    const input = { ...before.messages[1].message, message: "更新" };
    service.writeMessage(input, true);
    input.message = "呼び出し元で変更";
    const after = service.getSnapshot();
    expect(after).not.toBe(before);
    expect(after.messages[0]).toBe(before.messages[0]);
    expect(after.messages[1].message.message).toBe("更新");
    expect(after.messages[1].renderMode).toBe("trusted_html");
    expect(before.messages[1].message.message).toBe("履歴29");
    service.setSystemIcon("/new.webp");
    expect(service.getSnapshot().messages).toBe(after.messages);
    expect(after.systemIconUrl).toBe(empty.systemIconUrl);
    const icon = service.getSnapshot();
    listener.mockClear();
    service.setSystemIcon("/new.webp");
    expect(service.getSnapshot()).toBe(icon);
    expect(listener).not.toHaveBeenCalled();
    service.writeErrorMessage("同一エラー");
    const error = service.getSnapshot();
    service.writeErrorMessage("同一エラー");
    expect(service.getSnapshot()).toBe(error);
    expect(listener).toHaveBeenCalledOnce();
    stop();
    listener.mockClear();
    service.writeSystemMessage("解除後");
    expect(listener).not.toHaveBeenCalled();
});

it("重要エラーは会話の保持上限で消えず、明示的に閉じた後は再発を通知する", () => {
    const service = ChatMessageService.getService();
    service.writeErrorMessage("保存しておくエラー");
    const notice = service.getSnapshot().importantNotice;
    for (let i = 0; i < 31; i++) service.writeSystemMessage(`続く会話${i}`);
    expect(service.getSnapshot().importantNotice).toBe(notice);
    service.dismissImportantNotice();
    expect(service.getSnapshot().importantNotice).toBeUndefined();
    service.writeErrorMessage("保存しておくエラー");
    expect(service.getSnapshot().importantNotice?.message.message).toBe("保存しておくエラー");
});

it("同じ接続の認識文とせりふは同じ履歴と通知を更新し、別発話と次の接続は区別する", () => {
    const service = ChatMessageService.getService();
    const input = {
        speech_id: 4,
        message_id: "recognition",
        message_type: "user",
        speaker_id: "user",
        speaker_name: "User",
        message: "途中",
        created_at: 1,
    };
    const ids: string[] = [];
    const stop = service.subscribe(({ viewRecord }) => {
        if (viewRecord) ids.push(viewRecord.message.message_id);
    });
    service.writeSincroMessage(input, 1);
    const first = service.getSnapshot().messages[0].message;
    expect(first).toMatchObject({
        message: "途中",
        message_type: "system",
        speaker_name: "Glorious AI",
    });
    expect(input).toMatchObject({
        message_id: "recognition",
        message_type: "user",
        speaker_name: "User",
    });
    service.writeSincroMessage({ ...input, message: "訂正" }, 1);
    expect(service.getSnapshot().messages[0].message.message).toBe("訂正");
    const reply = {
        ...input,
        message_id: "reply",
        message_type: "system",
        speaker_id: "character",
        speaker_name: "キャラクター名",
        message: "せりふ",
    };
    service.writeSincroMessage(reply, 1);
    expect(service.getSnapshot().messages[0].message).toEqual({
        ...reply,
        message_id: first.message_id,
    });
    service.writeSincroMessage({ ...input, speech_id: 5 }, 1);
    service.writeSincroMessage(input, 2);
    stop();
    expect(ids.slice(0, 3)).toEqual(Array(3).fill(first.message_id));
    expect(new Set(ids).size).toBe(3);
    expect(
        service
            .getSnapshot()
            .messages.slice(0, 3)
            .map(({ message }) => message.message_id),
    ).toEqual([ids[4], ids[3], ids[0]]);
});

it("空の認識更新はchatとsincroの暫定表示を同じIDで取り消す", () => {
    const service = ChatMessageService.getService();
    const input = {
        speech_id: 90,
        message_id: "discard-recognition",
        message_type: "user",
        speaker_id: "user",
        speaker_name: "User",
        message: "途中",
        created_at: 1,
    };
    const listener = vi.fn();
    const stop = service.subscribe(listener);
    for (const write of [
        (message: typeof input) => service.writeMessage(message),
        (message: typeof input) => service.writeSincroMessage(message, 99),
    ]) {
        write(input);
        const id = service.getSnapshot().messages[0].message.message_id;
        write({ ...input, message: "" });
        expect(
            service.getSnapshot().messages.some(({ message }) => message.message_id === id),
        ).toBe(false);
        expect(listener).toHaveBeenLastCalledWith(
            expect.objectContaining({
                message: expect.objectContaining({ message_id: id, message: "" }),
            }),
        );
        const snapshot = service.getSnapshot();
        write({ ...input, message: "" });
        expect(service.getSnapshot()).toBe(snapshot);
    }
    stop();
});
