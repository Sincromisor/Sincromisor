"""モデルの共有と接続固有の逐次状態を分ける推論境界。"""

from typing import Protocol

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult


class RecognitionSession(Protocol):
    """一つの接続だけが使う認識状態。接続側は要求の完了を待って次の要求を送る。

    CPU暫定専用実行器に対応する実装は uses_cpu_partial_executor で振り分けを指定し、
    両実行器にまたがる接続状態を保護する。"""

    def recognize(
        self, request: SpeechExtractorResult, /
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


class RecognitionExecution(Protocol):
    """接続から見た非同期認識境界。同期CPU処理と取消可能なHTTP処理を同じ入口で扱う。"""

    def new_session(self) -> RecognitionSession:
        """接続終了まで一つの接続だけが所有する逐次状態を作る。"""
        ...

    async def recognize(
        self, session: RecognitionSession, spe_result: SpeechExtractorResult
    ) -> SpeechRecognizerResult:
        """累積音声の借用が終わってから戻る。取消時も使用中の処理を回収する。"""
        ...
