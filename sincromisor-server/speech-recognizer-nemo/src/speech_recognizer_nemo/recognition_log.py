"""GPU認識サービスで両モデルに共通する成功時の運用ログ。"""

from logging import Logger

from sincro_models import SpeechRecognizerResult


def log_recognition(
    logger: Logger,
    result: SpeechRecognizerResult,
    sample_count: int,
    elapsed: float,
    *,
    log_conversation: bool,
) -> None:
    """本文の記録を設定に従って切り替え、処理時間と標本数は常に記録する。"""
    ids = {
        "session_id": result.session_id,
        "speech_id": result.speech_id,
        "sequence_id": result.sequence_id,
        "confirmed": result.confirmed,
    }
    if log_conversation:
        logger.info(
            {"event": "recognition_result", **ids, "text": result.result_text()}
        )
    logger.info(
        {
            "event": "recognition_processing",
            **ids,
            "outcome": "success",
            "query_time": elapsed,
            "voice_size": sample_count,
        }
    )
