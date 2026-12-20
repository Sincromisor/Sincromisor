"""共有認識モデルを単一スレッドで所有し、接続側は認識完了を非同期に待つ。

推論キューの容量制御・原子キャンセル・保存受渡しを本モジュールが担い、
無通信タイマー駆動の CPU 退避・先読み復帰は `idle_scheduler` へ委譲する。
"""

import asyncio
import logging
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore
from time import perf_counter
from traceback import clear_frames

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult

from .idle_scheduler import (
    IdleLifecycleConfig,
    IdleOffloadScheduler,
    OffloadScheduleStatus,
)
from .recognition_storage import RecognitionStorage
from .recognizer_worker import RecognitionModel, RecognitionSession

LOGGER = logging.getLogger("sincro.RecognizerExecution")


async def _drain_started_inference[T](result: asyncio.Future[T]) -> None:
    """開始済み推論の完了を、重複キャンセルに耐えながら回収する。"""
    cleanup = asyncio.gather(result, return_exceptions=True)
    while not cleanup.done():
        try:
            await asyncio.shield(cleanup)
        except asyncio.CancelledError:
            # 終了要求が重なっても使用中の入力音声を先に解放しない。
            continue


class RecognizerExecution:
    """モデルの初期化・認識・アイドル退避・解放を直列化し、取消でも使用中の資源を保持する。"""

    def __init__(
        self,
        create_worker: Callable[[], RecognitionModel],
        storage: RecognitionStorage | None = None,
        max_pending: int = 32,
        *,
        idle_config: IdleLifecycleConfig | None = None,
        idle_timeout_seconds: float | None = None,
        on_idle: Callable[[RecognitionModel], object] | None = None,
        on_prewarm: Callable[[RecognitionModel], object] | None = None,
    ) -> None:
        """実行中と待機中を合計32件まで受け入れ、共有モデルと待機音声の増加を抑える。"""
        if max_pending <= 0:
            raise ValueError("Recognizer capacity must be positive.")
        resolved_idle = idle_config or IdleLifecycleConfig(
            timeout_seconds=idle_timeout_seconds,
            on_idle=on_idle,
            on_prewarm=on_prewarm,
        )
        # 構築前にアイドル秒数の妥当性を検証し、不正設定時はスレッドを起動しない。
        resolved_idle.normalized_timeout()
        self.capacity = BoundedSemaphore(max_pending)
        self.storage = storage
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="asr")
        self.worker: RecognitionModel | None = None
        self._idle_scheduler = IdleOffloadScheduler(
            self.executor,
            lambda: self.worker,
            resolved_idle,
        )
        try:
            self.worker = self.executor.submit(create_worker).result()
        except BaseException:
            self.executor.shutdown(wait=True, cancel_futures=True)
            raise
        self._idle_scheduler.arm_initial()

    @property
    def active_idle_timer_count(self) -> int:
        """追跡中のアイドルタイマースレッド数を返す。"""
        return self._idle_scheduler.tracked_timer_count

    def new_session(self) -> RecognitionSession:
        """接続固有の逐次状態を作る。共有モデルはここでは実行しない。"""
        if self.worker is None:
            raise RuntimeError("Recognizer is closed.")
        return self.worker.new_session()

    def schedule_prewarm(self) -> bool:
        """共有モデルの先読み復帰を単一推論スレッドへ非同期投入する。"""
        return self._idle_scheduler.schedule_prewarm()

    def cancel_pending_offload(self) -> None:
        """新規 WebSocket 接続の受理時に、未開始の即時退避ジョブを無効化する。"""
        self._idle_scheduler.cancel_pending_offload()

    def schedule_idle_offload_now(self) -> OffloadScheduleStatus:
        """推論・先読み非稼働時だけ即時 CPU 退避を単一推論スレッドへ投入する。"""
        return self._idle_scheduler.schedule_idle_offload_now()

    async def recognize(
        self,
        session: RecognitionSession,
        spe_result: SpeechExtractorResult,
    ) -> SpeechRecognizerResult:
        """未開始なら取り消し、開始済みならモデル復元後に取消を伝える。保存受理後は待たない。"""
        try:
            if self.worker is None:
                raise RuntimeError("Recognizer is closed.")
            if not self.capacity.acquire(blocking=False):
                raise RuntimeError("Recognizer capacity exceeded.")
            # deque.pop はスレッド間でも原子的。実行側と取消側の一方だけが入力を取得する。
            inputs = deque([(spe_result, session)])
            try:
                self._idle_scheduler.begin_request()
            except BaseException:
                inputs.clear()
                self.capacity.release()
                raise
            try:
                pending = self.executor.submit(self.__recognize, inputs, perf_counter())
            except BaseException:
                inputs.clear()
                self._idle_scheduler.end_request()
                self.capacity.release()
                raise

            # Future.cancel では内部キューの項目が残るため、取消も実際の取出し後に枠を返す。
            def _release(_future: object) -> None:
                try:
                    self._idle_scheduler.end_request()
                finally:
                    self.capacity.release()

            pending.add_done_callback(_release)
            result = asyncio.wrap_future(pending)
            try:
                completed = await asyncio.shield(result)
                if completed is None:
                    raise RuntimeError("Recognition input was unexpectedly cancelled.")
                recognized, trace = completed
            except asyncio.CancelledError:
                await self._handle_cancellation(inputs, result, spe_result)
                raise
            if self.storage is not None and spe_result.confirmed:
                await self.storage.submit(spe_result, recognized, trace)
            return recognized
        finally:
            # 呼出側が例外を保持しても、完了した実行器フレームに借用 PCM を残さない。
            del spe_result, session

    async def _handle_cancellation(
        self,
        inputs: deque[tuple[SpeechExtractorResult, RecognitionSession]],
        result: asyncio.Future[
            tuple[SpeechRecognizerResult, dict[str, object] | None] | None
        ],
        spe_result: SpeechExtractorResult,
    ) -> None:
        try:
            # 未開始なら音声参照を直ちに外し、キュー項目は空のまま回収させる。
            inputs.pop()
        except IndexError:
            # 開始済みスレッドは取消で止まらない。入力を再利用する前に推論を回収する。
            await _drain_started_inference(result)
        if self.storage is not None and spe_result.confirmed:
            self.storage.cancelled(spe_result)

    def __recognize(
        self,
        inputs: deque[tuple[SpeechExtractorResult, RecognitionSession]],
        queued_at: float,
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None] | None:
        """推論と補正だけを測り、保存待機を共有モデルの実行時間へ混ぜない。"""
        try:
            request, session = inputs.pop()
        except IndexError:
            return None
        started = perf_counter()
        outcome = "failed"
        try:
            if self.worker is None:
                raise RuntimeError("Recognizer is closed.")
            result = session.recognize(request)
            outcome = "success"
            return result
        except BaseException as error:
            # 既に戻ったモデル側のフレームも掃除する。現在の実行フレームは finally で外す。
            clear_frames(error.__traceback__)
            raise
        finally:
            # 保存分離前の execution_ms とは意味が異なる。保存は専用イベントで測る。
            LOGGER.info(
                {
                    "event": "recognition_execution",
                    "session_id": request.session_id,
                    "speech_id": request.speech_id,
                    "sequence_id": request.sequence_id,
                    "confirmed": request.confirmed,
                    "queue_wait_ms": (started - queued_at) * 1000,
                    "execution_ms": (perf_counter() - started) * 1000,
                    "outcome": outcome,
                }
            )
            del request, session

    def close(self) -> None:
        """全接続の終了後に呼び、タイマースレッドの完了回収とモデル解放を行う。"""
        self._idle_scheduler.close_and_join_timers()
        try:
            self.executor.submit(self.__release_worker).result()
        finally:
            self.executor.shutdown(wait=True, cancel_futures=True)

    def __release_worker(self) -> None:
        self.worker = None
