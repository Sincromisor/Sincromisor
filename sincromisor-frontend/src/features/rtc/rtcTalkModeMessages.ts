import { classifyRtcSignalingFailure } from "./rtcAuthFailure";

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
    if (talkMode === "translate") return "リアルタイム音声翻訳に接続します。";
    return "音声認識・合成システムに接続します。";
}

/**
 * 再試行できない終端失敗時の利用者向けエラー文言を返す。
 * サーバー内部パス等を露出せず、認証・権限エラーまたはモードに応じた復旧手順を示す。
 */
export function buildRtcTerminalFailureMessage(talkMode: string, error: unknown): string {
    const authKind = classifyRtcSignalingFailure(error);
    if (authKind === "unauthenticated") {
        return "認証が必要です。サインインページ（/auth/）からPasskeyでサインインしてください。";
    }
    if (authKind === "forbidden") {
        if (talkMode === "echo" || talkMode === "playback") {
            return "音声診断（echo / playback）は管理者（admin）専用です。管理者アカウントでサインインしてください。";
        }
        return "この操作を実行する権限がありません。権限またはセッション状態を確認してください。";
    }
    if (talkMode === "playback") {
        return "サンプル音声の再生を開始できませんでした。RTCサーバーの接続と再生素材（voice.opus・synthesis.json）を確認してください。";
    }
    const target =
        talkMode === "translate"
            ? "リアルタイム音声翻訳"
            : talkMode === "echo"
              ? "入力音声の折り返し診断"
              : "RTCサーバー";
    return `${target}への接続に失敗しました。${String(error)}`;
}

/** 利用者が明示停止した接続のモード別案内。 */
export function buildRtcStopSystemMessage(talkMode: string): string {
    if (talkMode === "echo") return "入力音声の折り返し診断を停止しました。";
    if (talkMode === "playback") return "サンプル音声の繰り返し再生を停止しました。";
    if (talkMode === "translate") return "リアルタイム音声翻訳との接続を停止しました。";
    return "音声認識・合成システムとの接続を停止しました。";
}
