"""CPU暫定認識と取消可能な確定HTTPを分け、確定結果の保存を一か所へ集約する。"""

import asyncio
import logging
from collections.abc import Callable
from dataclasses import asdict, dataclass
from time import perf_counter
from traceback import clear_frames

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.recognition_storage import RecognitionStorage
from sincro_recognizer.recognizer_execution import RecognizerExecution
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from sincro_recognizer.recognizer_worker import RecognitionSession

from .transcription import GemmaTranscriber


class GemmaSession:
    """接続のCPU逐次状態を所有する。確定転写の開始時に補助状態を捨て、次発話で作り直す。"""

    def __init__(self, create_partial: Callable[[], RecognitionSession]) -> None:
        self.create_partial = create_partial
        self.partial: RecognitionSession | None = None
        self.closed = False

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """共有CPU実行器から暫定時だけ呼ぶ。確定文をCPUへ代行させない。"""
        try:
            if self.closed or request.confirmed:
                raise RuntimeError("CPU captions require an open partial request")
            if self.partial is None:
                self.partial = self.create_partial()
            return self.partial.recognize(request)
        finally:
            del request

    def reset_partial(self) -> None:
        """CPU推論の回収後だけ呼び、HTTP待機中に補助復号の音声を保持しない。"""
        if self.partial is not None:
            self.partial.close()
            self.partial = None

    def close(self) -> None:
        """接続終了後は状態を再作成させず、残った補助音声を解放する。"""
        self.reset_partial()
        self.closed = True


@dataclass(frozen=True)
class GemmaResources:
    """プロセスが準備した実行器・転写・補正・保存の共有依存を束ねる。"""

    cpu: RecognizerExecution
    transcriber: GemmaTranscriber
    correction: RecognizerPostProcessor
    storage: RecognitionStorage


class GemmaExecution:
    """実行と待機を合計32件、確定HTTPを1件に制限する。枠は取消の回収後に返す。"""

    def __init__(
        self,
        resources: GemmaResources,
        max_pending: int = 32,
        timeout_seconds: float = 300,
    ) -> None:
        if max_pending <= 0 or timeout_seconds <= 0:
            raise ValueError("Gemma execution limits must be positive")
        self.resources = resources
        self.max_pending = max_pending
        self.timeout_seconds = timeout_seconds
        self.pending = 0
        self.http_lock = asyncio.Lock()

    def new_session(self) -> GemmaSession:
        """接続を跨いで補助字幕・音声・処理済み標本を共有しない。"""
        return GemmaSession(self.resources.cpu.new_session)

    async def recognize(
        self, session: RecognitionSession, spe_result: SpeechExtractorResult
    ) -> SpeechRecognizerResult:
        """推論と保存受理を分ける。CPU推論の取消回収は共通実行器へ委ねる。"""
        try:
            if not isinstance(session, GemmaSession) or session.closed:
                raise RuntimeError("Gemma session is not open")
            if self.pending >= self.max_pending:
                raise RuntimeError("Recognizer capacity exceeded")
            # 同じイベントループだけが操作し、待機に入る前に全経路共通の枠を確保する。
            self.pending += 1
            try:
                if not spe_result.confirmed:
                    return await self.resources.cpu.recognize(session, spe_result)
                session.reset_partial()
                queued_at = perf_counter()
                async with asyncio.timeout(self.timeout_seconds):
                    async with self.http_lock:
                        result, trace = await self._final(spe_result, queued_at)
            except asyncio.CancelledError:
                if spe_result.confirmed:
                    self.resources.storage.cancelled(spe_result)
                raise
            finally:
                self.pending -= 1
            # 待機中の切断は取消可能。受理後の保存は共有保存担当が独立して完了させる。
            await self.resources.storage.submit(spe_result, result, trace)
            return result
        except (asyncio.CancelledError, Exception) as error:
            clear_frames(error.__traceback__)
            raise
        finally:
            del spe_result, session

    async def _final(
        self, request: SpeechExtractorResult, queued_at: float
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """全音声の実転写だけへ辞書補正を適用し、CPU仮説との置換や混合をしない。"""
        started = perf_counter()
        outcome = "failed"
        try:
            text = await self.resources.transcriber.transcribe(request.voice)
            result = SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=True,
                result=[(text, None)],
            )
            trace = None
            if self.resources.correction.enabled:
                corrected = self.resources.correction.apply(result.result)
                result.result = list(corrected.corrected_result)
                trace = {
                    **asdict(corrected),
                    "decode_path": "baseline",
                    "model": "gemma",
                }
            outcome = "success"
            return result, trace
        finally:
            logging.getLogger("sincro.GemmaExecution").info(
                {
                    "event": "recognition_execution",
                    "session_id": request.session_id,
                    "speech_id": request.speech_id,
                    "sequence_id": request.sequence_id,
                    "confirmed": True,
                    "queue_wait_ms": (started - queued_at) * 1000,
                    "execution_ms": (perf_counter() - started) * 1000,
                    "outcome": outcome,
                }
            )
            del request
