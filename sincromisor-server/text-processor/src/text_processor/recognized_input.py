"""文章処理に到達した認識文の有効性を検証する。"""

import unicodedata
from logging import Logger

from sincro_models import TextProcessorRequest


def decode_recognized_input(pack: bytes, logger: Logger) -> TextProcessorRequest:
    """通常・投機要求を復号し、RTCと同じ文字・数字の判定で検証する。"""
    request = TextProcessorRequest.from_msgpack(pack)
    if any(
        unicodedata.category(char)[0] in {"L", "N"}
        for char in request.request_message.message
    ):
        return request
    logger.warning(
        {
            "event": "conversation_input_rejected",
            "session_id": request.session_id,
            "speech_id": request.request_message.speech_id,
            "sequence_id": request.sequence_id,
            "attempt_id": request.attempt_id,
            "confirmed": request.confirmed,
            "reason": "empty_transcript",
        }
    )
    # 不正要求として接続を終了し、RTCの既存の切断・世代回収処理へ伝える。
    raise ValueError("Text processor request contains no meaningful text")
