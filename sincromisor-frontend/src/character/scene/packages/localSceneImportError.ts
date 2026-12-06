/** UIに安全に表示できる定型文を、実装側の診断用メッセージと分ける。 */
const userMessages = {
    archiveFormat: "ZIPの形式または素材のパスを確認してください。",
    archiveLimit: "ZIPのサイズ、素材の数、または展開後のサイズが上限を超えています。",
    archiveCorrupt: "ZIPの内容が破損しています。作成し直してください。",
    manifestMissing: "ZIPのルートに scene.json がありません。",
    manifestInvalid: "scene.json の定義または素材のパスを確認してください。",
    assetMissing: "背景に必要な画像が不足しています。",
    imageInvalid: "PNGまたはWebPの静止画像を確認してください。",
    imageLimit: "画像の寸法が上限を超えています。",
    unsupported: "このブラウザーではZIPを展開できません。",
} as const;

/**
 * 個人背景のZIPを検証して取り込めないと判断した理由を表す。
 * 入力内容を含む元例外や診断用のmessageは画面に直接出さず、UIではcodeまたはuserMessageを使う。
 */
export class LocalSceneImportError extends Error {
    /** 利用者向けに失敗の理由と確認すべき箇所を示す定型文。 */
    readonly userMessage: string;

    constructor(
        readonly code: keyof typeof userMessages,
        message: string,
        readonly cause?: unknown,
    ) {
        super(message);
        this.name = "LocalSceneImportError";
        this.userMessage = userMessages[code];
    }
}
