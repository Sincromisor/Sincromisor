/**
 * RTC の `talkMode` 別に利用者へ表示する接続開始メッセージおよび終端失敗メッセージを組み立てる。
 */

/** 接続開始時にチャットログへ出力する案内メッセージを返す。 */
export function buildRtcStartSystemMessage(talkMode: string): string {
    if (talkMode === "echo") {
        return "入力音声の折り返し診断に接続します。認識・合成には接続しません。";
    }
    if (talkMode === "playback") {
        return "サンプル音声を繰り返します。既定音声: VOICEVOX:ずんだもん。";
    }
    return "音声認識・合成システムに接続します。";
}

/**
 * 再試行できない終端失敗時の利用者向けエラー文言を返す。
 * サーバー内部パス等を露出せず、モードに応じた復旧手順を示す。
 */
export function buildRtcTerminalFailureMessage(talkMode: string, error: unknown): string {
    if (talkMode === "playback") {
        return "サンプル音声の再生を開始できませんでした。RTCサーバーの接続と再生素材（voice.opus・synthesis.json）を確認してください。";
    }
    const target = talkMode === "echo" ? "入力音声の折り返し診断" : "RTCサーバー";
    return `${target}への接続に失敗しました。${String(error)}`;
}
