"""モデルの共有と接続固有の逐次状態を分ける推論境界。"""

from typing import Protocol

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult


class RecognitionSession(Protocol):
    """一つの接続だけが使う認識状態。実行器が推論を直列化する。"""

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """累積音声から全文仮説を返す。確定後は発話状態を解放する。"""
        ...

    def close(self) -> None:
        """実行完了後に接続の音声・復号状態を解放する。共有モデルは閉じない。"""
        ...


class RecognitionModel(Protocol):
    """共有モデルを所有し、接続ごとの状態を貸し出す。"""

    def new_session(self) -> RecognitionSession:
        """モデル操作をせず状態だけ生成する。返した状態は接続終了で破棄される。"""
        ...
