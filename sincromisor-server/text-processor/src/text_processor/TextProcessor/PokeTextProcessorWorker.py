# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""シンクロの確定入力を選択した方式で読み上げ用の増分に分ける。"""

from collections.abc import Generator
from functools import cache
from typing import Literal

from sincro_models import TextProcessorRequest, TextProcessorResult

from ..PokeText import PokeText
from .TextProcessorWorker import TextProcessorWorker


@cache
def _sudachi() -> PokeText:
    """重い辞書は従来方式が選ばれたときだけ作り、同期処理間で再利用する。"""
    return PokeText()


def _punctuation(text: str, limit: int) -> Generator[str]:
    """終端記号の連続をまとめ、区切りのない入力でも上限を超えないようにする。"""
    marks = "、。，．,.！？!?\n"
    start = 0
    for end, char in enumerate(text, 1):
        boundary = char in marks and (end == len(text) or text[end] not in marks)
        if boundary or end - start >= limit or end == len(text):
            yield text[start:end]
            start = end


class PokeTextProcessorWorker(TextProcessorWorker):
    """新規入力を変換し、運用ログの本文制御は共通ワーカーへ委ねる。"""

    def __init__(
        self,
        segmentation: Literal["sudachi", "punctuation"] = "sudachi",
        max_chars: int = 48,
    ) -> None:
        """起動設定に従い、句読点方式では辞書の初期化を省く。"""
        super().__init__()
        self._tokenizer = _sudachi() if segmentation == "sudachi" else None
        self._max_chars = max_chars

    def process(
        self,
        request: TextProcessorRequest,
    ) -> Generator[TextProcessorResult]:
        """要求本文を変換した増分と最後の確定結果を返す。変換失敗は呼び出し元へ伝える。"""
        response: TextProcessorResult = TextProcessorResult.from_request(
            message_type=self.message_type,
            speaker_id=self.speaker_id,
            speaker_name=self.speaker_name,
            request=request,
        )
        message = request.request_message.message
        chunks = (
            self._tokenizer.convert(message)
            if self._tokenizer
            else _punctuation(message, self._max_chars)
        )
        for text in chunks:
            if not response.append_response_message(text):
                continue
            # 記号だけの区間も字幕と最終履歴には残し、合成要求だけを抑止する。
            if self._tokenizer is None and not any(
                c.isalnum() for c in response.voice_text or ""
            ):
                response.voice_text = None
                continue
            yield response
        response.finalize()
        if self._tokenizer is None:
            response.voice_text = None
        yield response
