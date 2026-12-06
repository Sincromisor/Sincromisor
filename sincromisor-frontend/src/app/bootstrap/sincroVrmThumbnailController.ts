import type { VrmPortraitImage } from "../../character/vrmCharacter/vrmPortraitImage";
import { frontendLogger } from "../../shared/logging/appLogger";
import type { SincroAppController } from "../controller";

const DEFAULT_SYSTEM_ICON_URL = "/images/icon-system.webp";

type PortraitServices = {
    dialog: Pick<
        SincroAppController["dialog"],
        "loadVrmThumbnailBlob" | "saveVrmThumbnailBlob" | "waitForVrmSelection"
    >;
    chat: Pick<SincroAppController["chat"], "setSystemIcon">;
};

/** 選択ごとに顔アイコンを復元・保存し、タイトルバー・チャット・履歴が参照するURLを所有する。 */
export class SincroVrmThumbnailController {
    private generation = 0;
    private released = false;
    private generatedUrl?: string;
    private hasPortrait = false;
    private restoring?: Promise<void>;

    constructor(private readonly app: PortraitServices) {}

    /** 新しい選択が採用されるまで、表示中のモデルとそのアイコンを保つ。 */
    invalidate(): void {
        ++this.generation;
        this.hasPortrait = false;
    }

    /** 開始前の履歴にも保存画像を表示する。直後に開始された場合は同じ復元結果を使う。 */
    restoreCached(): void {
        const generation = this.generation;
        this.restoring = (async () => {
            await this.app.dialog.waitForVrmSelection();
            if (!this.isCurrent(generation)) return;
            const blob = await this.app.dialog.loadVrmThumbnailBlob();
            if (blob && this.isCurrent(generation)) this.display(blob);
        })().catch((error) => {
            frontendLogger.warn("Failed to load cached VRM thumbnail.", { error });
        });
    }

    /** 撮影中も旧アイコンを表示し、採用側に渡した関数が呼ばれた時だけ置き換える。 */
    async prepare(
        readPortrait: () => Promise<VrmPortraitImage>,
        modelIsCurrent: () => boolean,
    ): Promise<(() => void) | undefined> {
        const generation = this.generation;
        const isCurrent = () => this.isCurrent(generation) && modelIsCurrent();
        await this.restoring;
        if (!isCurrent() || this.hasPortrait) return undefined;
        let image: VrmPortraitImage;
        try {
            image = await readPortrait();
        } catch (error) {
            frontendLogger.warn("Failed to obtain VRM portrait.", { error });
        }
        return () => {
            if (!isCurrent()) return;
            this.display(image);
            if (image instanceof Blob && isCurrent()) {
                void this.app.dialog.saveVrmThumbnailBlob(image, isCurrent).catch((error) => {
                    frontendLogger.warn("Failed to cache VRM thumbnail.", { error });
                });
            }
        };
    }

    private isCurrent(generation: number): boolean {
        return !this.released && generation === this.generation;
    }

    private display(image: VrmPortraitImage): void {
        const ownedUrl = image instanceof Blob ? URL.createObjectURL(image) : undefined;
        if (this.generatedUrl) URL.revokeObjectURL(this.generatedUrl);
        // 通知でアプリが解除されても自前のURLだけを解放できるよう、先に登録する。
        this.generatedUrl = ownedUrl;
        this.hasPortrait = image !== undefined;
        this.app.chat.setSystemIcon(
            typeof image === "string" ? image : (ownedUrl ?? DEFAULT_SYSTEM_ICON_URL),
        );
    }

    /** 解除後の復元・撮影結果を無効にし、表示用に生成したURLを解放する。 */
    release(): void {
        this.released = true;
        this.invalidate();
        if (this.generatedUrl) URL.revokeObjectURL(this.generatedUrl);
        this.generatedUrl = undefined;
    }
}
