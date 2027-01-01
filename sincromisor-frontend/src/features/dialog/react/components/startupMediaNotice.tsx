import type { SincroAppSettingsSnapshot } from "../../../../app/controller";

/** 選択中の体験に応じた送信・保存先を、データ説明モーダルの本文へまとめる。 */
export function StartupMediaNotice({ settings }: { settings: SincroAppSettingsSnapshot }) {
    const recognizesSpeech = settings.talkMode === "chat" || settings.talkMode === "sincro";
    return (
        <div className="settingsPrimitiveFieldStack">
            <p className="settingsPrimitiveFieldDescription">
                音声を接続先のサーバーに送信します。
                {recognizesSpeech
                    ? "サーバーの設定によっては、録音データと音声認識の結果が保存されます。"
                    : ""}
            </p>
            <ul>
                <li>
                    {settings.talkMode === "translate"
                        ? "音声を翻訳に使います。自分の声以外は声色見本（先頭10秒以内）も送信します。誤訳が生じる場合があります。"
                        : recognizesSpeech
                          ? "音声を認識・応答・音声合成に使います。"
                          : "音声診断は認識・応答生成を使いません。折り返しでは送った入力を返し、サンプル再生では入力を再生に使いません。"}
                    {settings.talkMode === "chat" ? "会話履歴もサーバーに保存します。" : ""}
                </li>
                <li>
                    カメラ映像はブラウザー内で顔・視線・姿勢の追跡に使い、サーバーへ送りません。
                </li>
                <li>
                    選択したVRM、個人背景、設定はこのブラウザーに保存します。VRMや個人背景のファイルはサーバーへ送りません。
                </li>
            </ul>
        </div>
    );
}
