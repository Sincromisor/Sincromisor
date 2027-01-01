"""逐次生成にも既存の取得元・時間・詳細ログ契約を適用し、本文は明示設定時だけ残す。"""

import logging
from collections.abc import Generator
from contextlib import contextmanager
from time import perf_counter
from typing import TYPE_CHECKING

from sincro_config.runtime_diagnostics import failure_fields
from sincro_models import VoiceSynthesizerRequest
from voice_synthesizer.analyzer_client import AnalyzerError
from voice_synthesizer.voice_stream import StreamContext

if TYPE_CHECKING:
    from voice_synthesizer.VoiceSynthesizer.VoiceCacheManager import VoiceCacheManager


@contextmanager
def stream_log(
    manager: VoiceCacheManager, request: VoiceSynthesizerRequest, context: StreamContext
) -> Generator[None]:
    """要求単位の開始・終了を記録する。区間や口形を通常ログへ混ぜない。

    配信側は送信完了後に次の区間を読み、終了時は読取りを回収してから
    iteratorを閉じるため、終了ログで先頭区間の送信時間（ms）を参照できる。
    未送信の場合は None を記録する。
    """
    started = perf_counter()
    ids = context.ids
    manager.logger.info({"event": "synthesis_processing", **ids, "outcome": "started"})
    if manager.log_synthesis:
        manager.logger.info(
            {
                "event": "synthesis_request",
                **ids,
                "text": request.message,
                "parameters": request.model_dump(exclude={"message", "speech_id"}),
            }
        )
    try:
        yield
    except (Exception, GeneratorExit) as error:
        peer = (
            context.engine
            if context.cache_source == "generated"
            else context.cache_source
        )
        manager.logger.log(
            logging.INFO
            if context.cancelled.is_set()
            and isinstance(error, (GeneratorExit, InterruptedError))
            else logging.WARNING,
            {
                "event": "synthesis_processing",
                **ids,
                "outcome": "cancelled"
                if isinstance(error, (GeneratorExit, InterruptedError))
                else "failed",
                "duration_ms": (perf_counter() - started) * 1000,
                "cache": context.cache_source,
                "ttfa_ms": context.ttfa_ms,
                "stage": "synthesis",
                "peer": "japanese_analyzer"
                if isinstance(error, AnalyzerError)
                else peer,
                **failure_fields(error),
            },
        )
        raise
    if manager.log_synthesis:
        # 保存省略時も、完成WAVを作らず生成条件と長さの成功ログを維持する。
        query = context.query
        manager.logger.info(
            {
                "event": "synthesis_result",
                **ids,
                "text": request.message,
                "style_id": request.style_id,
                "audio_format": "audio/wav",
                "parameters": query.model_dump(exclude={"accent_phrases", "kana"})
                if query is not None
                else {"engine": context.engine},
                "cache": context.cache_source,
                "outcome": "success",
                "query_time": perf_counter() - started,
                "speaking_time": context.speaking_time,
            }
        )
    manager.logger.info(
        {
            "event": "synthesis_processing",
            **ids,
            "outcome": "success",
            "cache": context.cache_source,
            "ttfa_ms": context.ttfa_ms,
            "duration_ms": (perf_counter() - started) * 1000,
        }
    )
