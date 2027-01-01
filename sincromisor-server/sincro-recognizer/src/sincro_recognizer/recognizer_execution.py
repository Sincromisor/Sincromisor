"""共有認識モデルを主実行スレッドで所有し、接続側は認識完了を非同期に待つ。

推論キューの容量制御・原子キャンセル・保存受渡しを本モジュールが担い、
無通信タイマー駆動の CPU 退避・先読み復帰は `idle_scheduler` へ委譲する。
"""

import asyncio
import logging
from collections import deque
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from threading import BoundedSemaphore, Lock
from time import perf_counter
from traceback import clear_frames
from typing import Literal

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult

from .idle_scheduler import (
    IdleLifecycleConfig,
    IdleOffloadScheduler,
    OffloadScheduleStatus,
)
from .recognition_storage import RecognitionStorage
from .recognizer_worker import RecognitionModel, RecognitionSession

# 実行レーンは認識実行ログにも使用する固定値。
type ExecutionLane = Literal["primary", "cpu_partial", "primary_preconfirm"]
# 認識結果と確定時の保存用補正情報。
type RecognitionOutput = tuple[SpeechRecognizerResult, dict[str, object] | None]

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
    """主実行器でモデル操作を直列化し、CPU暫定認識を別実行器で直列化する。"""

    # reason: 既存の呼び出しに対応するため、idle_config と個別指定の両方を受け付ける。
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
        # CPU認識器の演算内並列度を考慮し、接続数にかかわらずCPU暫定推論は同時1件に制限する。
        self._cpu_partial_executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="asr-cpu-partial"
        )
        # 終了開始と両実行器への受付を排他し、モデル解放後の投入を防ぐ。
        self._admission_lock = Lock()
        self._closing = False
        self.worker: RecognitionModel | None = None
        self._idle_scheduler = IdleOffloadScheduler(
            self.executor,
            lambda: self.worker,
            resolved_idle,
        )
        try:
            self.worker = self.executor.submit(create_worker).result()
        except BaseException:
            self._cpu_partial_executor.shutdown(wait=True, cancel_futures=True)
            self.executor.shutdown(wait=True, cancel_futures=True)
            raise
        self._idle_scheduler.arm_initial()

    @property
    def active_idle_timer_count(self) -> int:
        """追跡中のアイドルタイマースレッド数を返す。"""
        return self._idle_scheduler.tracked_timer_count

    def new_session(self) -> RecognitionSession:
        """接続固有の逐次状態を作る。共有モデルはここでは実行しない。"""
        with self._admission_lock:
            if self._closing or self.worker is None:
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

    def can_schedule_preconfirm(self) -> bool:
        """主実行スレッドが空いており GPU モデルが稼働中（非退避）のときだけ先行認識を許可する。"""
        with self._admission_lock:
            return self._can_schedule_preconfirm_locked()

    def _can_schedule_preconfirm_locked(self) -> bool:
        if self._closing or self.worker is None:
            return False
        if self._idle_scheduler.is_busy():
            return False
        return not bool(getattr(self.worker, "is_offloaded_to_cpu", False))

    async def preconfirm(
        self,
        session: RecognitionSession,
        spe_result: SpeechExtractorResult,
    ) -> bool:
        """過負荷や退避中でない場合だけ、休止入りした未確定発話を主実行器で1回先行認識する。

        キュー滞留・退避中・枠満杯時は例外にせず False を返し、既存の通常確定認識へ縮退する。
        保存処理（RecognitionStorage）は呼び出さない。
        """
        try:
            preconfirm_fn = getattr(session, "preconfirm", None)
            if not callable(preconfirm_fn):
                return False
            inputs = deque([(spe_result, session)])
            pending = self._submit_preconfirm_if_idle(inputs)
            if pending is None:
                return False
            result = asyncio.wrap_future(pending)
            try:
                await asyncio.shield(result)
            except asyncio.CancelledError:
                await self._handle_cancellation(inputs, result, spe_result)
                raise
            return True
        finally:
            del spe_result, session

    def _submit_preconfirm_if_idle(
        self,
        inputs: deque[tuple[SpeechExtractorResult, RecognitionSession]],
    ) -> Future[RecognitionOutput | None] | None:
        """主実行器が完全に空いている場合だけ先行認識を投入し、競合時は投入せず退避する。"""
        with self._admission_lock:
            if not self._can_schedule_preconfirm_locked():
                inputs.clear()
                return None
            if not self.capacity.acquire(blocking=False):
                inputs.clear()
                return None
            try:
                return self._submit_reserved(inputs, "primary_preconfirm")
            except BaseException:
                self.capacity.release()
                inputs.clear()
                raise

    async def recognize(
        self,
        session: RecognitionSession,
        spe_result: SpeechExtractorResult,
    ) -> SpeechRecognizerResult:
        """未開始なら取り消し、開始済みならモデル復元後に取消を伝える。保存受理後は待たない。"""
        try:
            # 判定は接続の不変設定と要求の確定状態だけを参照する。
            selector = getattr(session, "uses_cpu_partial_executor", None)
            lane: ExecutionLane = (
                "cpu_partial"
                if callable(selector) and selector(spe_result)
                else "primary"
            )
            # deque.pop はスレッド間でも原子的。実行側と取消側の一方だけが入力を取得する。
            inputs = deque([(spe_result, session)])
            pending = self._submit(inputs, lane)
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

    def _submit(
        self,
        inputs: deque[tuple[SpeechExtractorResult, RecognitionSession]],
        lane: ExecutionLane,
    ) -> Future[RecognitionOutput | None]:
        """両実行器で受付枠を共有し、投入失敗時にも予約を返す。"""
        try:
            with self._admission_lock:
                if self._closing or self.worker is None:
                    raise RuntimeError("Recognizer is closed.")
                if not self.capacity.acquire(blocking=False):
                    raise RuntimeError("Recognizer capacity exceeded.")
                try:
                    return self._submit_reserved(inputs, lane)
                except BaseException:
                    self.capacity.release()
                    raise
        except BaseException:
            inputs.clear()
            raise

    def _submit_reserved(
        self,
        inputs: deque[tuple[SpeechExtractorResult, RecognitionSession]],
        lane: ExecutionLane,
    ) -> Future[RecognitionOutput | None]:
        """受付枠の予約後に投入し、実際のキュー回収まで枠を保持する。"""
        primary = lane != "cpu_partial"
        # CPU暫定はGPUモデルを使用しないため、GPU退避・先読みの稼働判定から分離する。
        executor = self.executor if primary else self._cpu_partial_executor
        if primary:
            self._idle_scheduler.begin_request()
        try:
            pending = executor.submit(self.__recognize, inputs, perf_counter(), lane)
        except BaseException:
            if primary:
                self._idle_scheduler.end_request()
            raise

        # Future.cancel では内部キューの項目が残るため、取消も実際の取出し後に枠を返す。
        def _release(_future: object) -> None:
            try:
                if primary:
                    self._idle_scheduler.end_request()
            finally:
                self.capacity.release()

        pending.add_done_callback(_release)
        return pending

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
        lane: ExecutionLane,
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None] | None:
        """推論と補正だけを測り、保存待機を共有モデルの実行時間へ混ぜない。"""
        try:
            request, session = inputs.pop()
        except IndexError:
            return None
        started = perf_counter()
        outcome = "failed"
        diagnostics: dict[str, object] = {
            "confirmed_reuse": "none",
            "preconfirmed": False,
            "trimmed_samples": 0,
        }
        try:
            if self.worker is None:
                raise RuntimeError("Recognizer is closed.")
            if lane == "primary_preconfirm":
                preconfirm_fn = getattr(session, "preconfirm", None)
                if callable(preconfirm_fn):
                    preconfirm_fn(request)
                outcome = "success"
                return None
            result = session.recognize(request)
            outcome = "success"
            return result
        except BaseException as error:
            # 既に戻ったモデル側のフレームも掃除する。現在の実行フレームは finally で外す。
            clear_frames(error.__traceback__)
            raise
        finally:
            consume_diag = getattr(session, "consume_execution_diagnostics", None)
            if callable(consume_diag):
                extra = consume_diag()
                if isinstance(extra, dict):
                    diagnostics.update(extra)
            # 保存分離前の execution_ms とは意味が異なる。保存は専用イベントで測る。
            LOGGER.info(
                {
                    "event": "recognition_execution",
                    "session_id": request.session_id,
                    "speech_id": request.speech_id,
                    "sequence_id": request.sequence_id,
                    "confirmed": request.confirmed,
                    "execution_lane": lane,
                    "queue_wait_ms": (started - queued_at) * 1000,
                    "execution_ms": (perf_counter() - started) * 1000,
                    "outcome": outcome,
                    **diagnostics,
                }
            )
            del request, session

    def close(self) -> None:
        """全接続の終了後に呼び、タイマースレッドの完了回収とモデル解放を行う。"""
        with self._admission_lock:
            self._closing = True
            self._idle_scheduler.close_and_join_timers()
        # CPU暫定の実行・先読み予約が終了するまで共有モデルを保持する。
        # 受付済み項目は取消済みの空入力も含め回収し、その後主実行器でモデルを解放する。
        self._cpu_partial_executor.shutdown(wait=True)
        try:
            self.executor.submit(self.__release_worker).result()
        finally:
            self.executor.shutdown(wait=True, cancel_futures=True)

    def __release_worker(self) -> None:
        # ネイティブ資源を持つモデルは、全実行器の使用終了後に主実行器で明示解放する。
        worker, self.worker = self.worker, None
        close = getattr(worker, "close", None)
        if callable(close):
            close()
