import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SincroVrmThumbnailController } from "../sincroVrmThumbnailController";

const app = {
    dialog: {
        waitForVrmSelection: () => undefined,
        loadVrmThumbnailBlob: vi.fn(async (): Promise<Blob | undefined> => undefined),
        saveVrmThumbnailBlob: vi.fn(async (_blob: Blob, _isCurrent: () => boolean) => {}),
    },
    chat: { setSystemIcon: vi.fn() },
};
const current = () => true;
beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:owned-icon");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it("復元中の開始は保存画像を待ち、同じ選択を撮影・再保存しない", async () => {
    const thumbs = new SincroVrmThumbnailController(app);
    const read = vi.fn(async () => new Blob());
    const cached = pendingBlob();
    app.dialog.loadVrmThumbnailBlob.mockReturnValueOnce(cached.promise);
    thumbs.restoreCached();
    const prepared = thumbs.prepare(read, current);
    cached.resolve(new Blob());
    expect(await prepared).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(app.chat.setSystemIcon).toHaveBeenCalledExactlyOnceWith("blob:owned-icon");
    expect(app.dialog.saveVrmThumbnailBlob).not.toHaveBeenCalled();
});

it("モデル採用後にだけ顔を表示し、保存が失敗しても再開始で使い回す", async () => {
    const thumbs = new SincroVrmThumbnailController(app);
    app.dialog.saveVrmThumbnailBlob.mockRejectedValueOnce(new Error("cache unavailable"));
    const read = vi.fn(async () => new Blob());
    const show = await thumbs.prepare(read, current);
    expect(app.chat.setSystemIcon).not.toHaveBeenCalled();
    show?.();
    expect(app.chat.setSystemIcon).toHaveBeenCalledExactlyOnceWith("blob:owned-icon");
    expect(app.dialog.saveVrmThumbnailBlob).toHaveBeenCalledOnce();
    expect(await thumbs.prepare(read, current)).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
});

it.each(["選び直し", "解除", "読込取消し"])(
    "%s後に完了した撮影は表示・保存しない",
    async (reason) => {
        const thumbs = new SincroVrmThumbnailController(app);
        const shot = pendingBlob();
        let loading = true;
        const read = vi.fn(() => shot.promise);
        const pending = thumbs.prepare(read, () => loading);
        await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
        if (reason === "解除") thumbs.release();
        else if (reason === "選び直し") thumbs.invalidate();
        else loading = false;
        shot.resolve(new Blob());
        (await pending)?.();
        expect(URL.createObjectURL).not.toHaveBeenCalled();
        expect(app.dialog.saveVrmThumbnailBlob).not.toHaveBeenCalled();
    },
);

it("復元の後着を捨て、画像なしなら既定へ戻し、ローダー所有のURLを解放しない", async () => {
    const thumbs = new SincroVrmThumbnailController(app);
    const cached = pendingBlob();
    app.dialog.loadVrmThumbnailBlob.mockReturnValueOnce(cached.promise);
    thumbs.restoreCached();
    await vi.waitFor(() => expect(app.dialog.loadVrmThumbnailBlob).toHaveBeenCalledOnce());
    thumbs.invalidate();
    cached.resolve(new Blob());
    (await thumbs.prepare(async () => "blob:embedded", current))?.();
    expect(app.chat.setSystemIcon).toHaveBeenCalledExactlyOnceWith("blob:embedded");
    thumbs.invalidate();
    (await thumbs.prepare(async () => undefined, current))?.();
    expect(app.chat.setSystemIcon).toHaveBeenLastCalledWith("/images/icon-system.webp");
    thumbs.release();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
});

function pendingBlob() {
    let resolve = (_blob: Blob) => {};
    const promise = new Promise<Blob>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
