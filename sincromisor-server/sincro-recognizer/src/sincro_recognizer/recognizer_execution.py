"""共有認識モデルを単一スレッドで所有し、接続側は認識完了を非同期に待つ。"""

import asyncio
import logging
import math
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore, Lock, Timer, current_thread
from time import perf_counter
from traceback import clear_frames
from typing import Literal

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult

from .recognition_storage import RecognitionStorage
from .recognizer_worker import RecognitionModel, RecognitionSession


class RecognizerExecution:
    """モデルの初期化・認識・アイドル退避・解放を直列化し、取消でも使用中の資源を保持する。"""

    def __init__(
        self,
        create_worker: Callable[[], RecognitionModel],
        storage: RecognitionStorage | None = None,
        max_pending: int = 32,
        *,
        idle_timeout_seconds: float | None = None,
        on_idle: Callable[[RecognitionModel], object] | None = None,
        on_prewarm: Callable[[RecognitionModel], object] | None = None,
    ) -> None:
        """実行中と待機中を合計32件まで受け入れ、共有モデルと待機音声の増加を抑える。"""
        if max_pending <= 0:
            raise ValueError("Recognizer capacity must be positive.")
        if idle_timeout_seconds is not None and (
            not math.isfinite(idle_timeout_seconds) or idle_timeout_seconds < 0
        ):
            raise ValueError("Idle timeout must be a finite non-negative number.")
        self.capacity = BoundedSemaphore(max_pending)
        self.storage = storage
        self._idle_timeout_seconds = (
            float(idle_timeout_seconds)
            if idle_timeout_seconds is not None and idle_timeout_seconds > 0
            else None
        )
        self._on_idle = on_idle
        self._on_prewarm = on_prewarm
        self._idle_lock = Lock()
        # 以下のタイマー・世代・実行中・先読み状態はすべて self._idle_lock で保護する。
        self._idle_timer: Timer | None = None
        self._idle_timers: set[Timer] = set()
        self._idle_generation = 0
        self._in_flight = 0
        self._prewarm_pending = False
        self._prewarm_running = False
        self._offload_pending = False
        self._offload_running = False
        self._closing = False
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="asr")
        try:
            self.worker: RecognitionModel | None = self.executor.submit(
                create_worker
            ).result()
        except BaseException:
            self.executor.shutdown(wait=True, cancel_futures=True)
            raise
        with self._idle_lock:
            self._arm_idle_timer_locked()

    def new_session(self) -> RecognitionSession:
        """接続固有の逐次状態を作る。共有モデルはここでは実行しない。"""
        if self.worker is None:
            raise RuntimeError("Recognizer is closed.")
        return self.worker.new_session()

    def schedule_prewarm(self) -> bool:
        """共有モデルの先読み復帰を単一推論スレッドへ非同期投入する。

        Returns:
            先読みジョブを新規に投入できた場合は True。終了中、未設定、または
            先読みが待機中・実行中の場合は重複投入を抑止して False を返す。

        投入時点でアイドルタイマーを解除し、復帰完了後は無通信のままGPU常駐し続けないよう
        アイドルタイマーを再武装する。単一スレッド直列実行のため、先読み実行中に届いた
        後続要求は復帰完了まで待機する。
        """
        with self._idle_lock:
            if (
                self._closing
                or self.worker is None
                or self._on_prewarm is None
                or self._prewarm_pending
                or self._prewarm_running
            ):
                return False
            self._idle_generation += 1
            self._cancel_idle_timer_locked()
            self._prewarm_pending = True
            try:
                self.executor.submit(self.__run_prewarm)
            except RuntimeError:
                self._prewarm_pending = False
                if self._in_flight == 0:
                    self._arm_idle_timer_locked()
                return False
            return True

    def cancel_pending_offload(self) -> None:
        """新規WebSocket接続の受理時に、未開始の即時退避ジョブを無効化する。"""
        with self._idle_lock:
            if self._offload_pending:
                self._idle_generation += 1

    def schedule_idle_offload_now(self) -> Literal["accepted", "busy", "noop"]:
        """推論・先読み非稼働時だけ即時CPU退避を単一推論スレッドへ投入する安全なヒント入口。

        アクティブ推論または先読み復帰が進行中の場合は中断せず ``"busy"`` を返す。
        退避設定が無効（``idle_timeout_seconds`` 未設定または ``on_idle`` 未設定）、
        終了中、または退避ジョブが既に待機・実行中の場合は ``"noop"`` を返す。
        WebSocket接続数の確認は呼び出し元（HTTP境界）が行う。
        """
        with self._idle_lock:
            if (
                self._closing
                or self.worker is None
                or self._on_idle is None
                or self._idle_timeout_seconds is None
                or self._offload_pending
                or self._offload_running
            ):
                return "noop"
            if (
                self._in_flight > 0
                or self._prewarm_pending
                or self._prewarm_running
            ):
                return "busy"
            self._idle_generation += 1
            generation = self._idle_generation
            self._cancel_idle_timer_locked()
            self._offload_pending = True
            try:
                self.executor.submit(self.__run_idle_offload, generation)
            except RuntimeError:
                self._offload_pending = False
                return "noop"
            return "accepted"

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
            # deque.popはスレッド間でも原子的。実行側と取消側の一方だけが入力を取得する。
            inputs = deque([(spe_result, session)])
            with self._idle_lock:
                if self._closing:
                    inputs.clear()
                    self.capacity.release()
                    raise RuntimeError("Recognizer is closed.")
                # 要求受付から完了までアイドルタイマーを停止し、推論中の退避を防ぐ。
                self._in_flight += 1
                self._idle_generation += 1
                self._cancel_idle_timer_locked()
            try:
                pending = self.executor.submit(self.__recognize, inputs, perf_counter())
            except BaseException:
                inputs.clear()
                self._on_request_finished()
                self.capacity.release()
                raise

            # Future.cancelでは内部キューの項目が残るため、取消も実際の取出し後に枠を返す。
            # 保存受渡し待ちでは推論枠を占有しない。
            def _release(_future: object) -> None:
                try:
                    self._on_request_finished()
                finally:
                    self.capacity.release()

            pending.add_done_callback(_release)
            result = asyncio.wrap_future(pending)
            try:
                completed = await asyncio.shield(result)
                assert completed is not None
                recognized, trace = completed
            except asyncio.CancelledError:
                try:
                    # 未開始なら音声参照を直ちに外し、キュー項目は空のまま回収させる。
                    inputs.pop()
                except IndexError:
                    # 開始済みスレッドは取消で止まらない。入力を再利用する前に推論を回収する。
                    cleanup = asyncio.gather(result, return_exceptions=True)
                    while not cleanup.done():
                        try:
                            await asyncio.shield(cleanup)
                        except asyncio.CancelledError:
                            # 終了要求が重なっても使用中の入力音声を先に解放しない。
                            continue
                if self.storage is not None and spe_result.confirmed:
                    self.storage.cancelled(spe_result)
                raise
            if self.storage is not None and spe_result.confirmed:
                await self.storage.submit(spe_result, recognized, trace)
            return recognized
        finally:
            # 呼出側が例外を保持しても、完了した実行器フレームに借用PCMを残さない。
            del spe_result, session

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
            assert self.worker is not None
            result = session.recognize(request)
            outcome = "success"
            return result
        except BaseException as error:
            # 既に戻ったモデル側のフレームも掃除する。現在の実行フレームはfinallyで外す。
            clear_frames(error.__traceback__)
            raise
        finally:
            # 保存分離前のexecution_msとは意味が異なる。保存は専用イベントで測る。
            logging.getLogger("sincro.RecognizerExecution").info(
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
        with self._idle_lock:
            self._closing = True
            self._cancel_idle_timer_locked()
            timers = list(self._idle_timers)
            self._idle_timers.clear()
        for timer in timers:
            timer.cancel()
        me = current_thread()
        for timer in timers:
            if timer.is_alive() and timer is not me:
                timer.join(timeout=5.0)
        try:
            self.executor.submit(self.__release_worker).result()
        finally:
            self.executor.shutdown(wait=True, cancel_futures=True)

    def __release_worker(self) -> None:
        self.worker = None

    def _cancel_idle_timer_locked(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None
        # キャンセル済みで終了したタイマー参照を回収し、長期稼働での蓄積を防ぐ。
        self._idle_timers = {t for t in self._idle_timers if t.is_alive()}

    def _arm_idle_timer_locked(self) -> None:
        self._cancel_idle_timer_locked()
        if (
            self._closing
            or self._in_flight > 0
            or self._prewarm_pending
            or self._prewarm_running
            or self._idle_timeout_seconds is None
            or self._on_idle is None
        ):
            return
        generation = self._idle_generation
        timer_holder: list[Timer] = []

        def _fire() -> None:
            try:
                self._schedule_idle_offload(generation)
            finally:
                with self._idle_lock:
                    if timer_holder:
                        self._idle_timers.discard(timer_holder[0])

        timer = Timer(self._idle_timeout_seconds, _fire)
        timer.daemon = True
        timer_holder.append(timer)
        self._idle_timer = timer
        self._idle_timers.add(timer)
        timer.start()

    def _on_request_finished(self) -> None:
        with self._idle_lock:
            self._in_flight = max(0, self._in_flight - 1)
            if self._in_flight == 0:
                self._arm_idle_timer_locked()

    def _schedule_idle_offload(self, generation: int) -> None:
        """タイマースレッドからはモデルへ直接触れず、単一推論スレッドへ投入するだけにする。"""
        with self._idle_lock:
            if (
                self._closing
                or self._in_flight > 0
                or self._prewarm_pending
                or self._prewarm_running
                or self._offload_pending
                or self._offload_running
                or generation != self._idle_generation
            ):
                return
            self._idle_timer = None
            self._offload_pending = True
            try:
                self.executor.submit(self.__run_idle_offload, generation)
            except RuntimeError:
                self._offload_pending = False
                return

    def __run_prewarm(self) -> None:
        """単一推論スレッド上で先読み復帰を実行し、完了後にアイドルタイマーを再武装する。"""
        with self._idle_lock:
            self._prewarm_pending = False
            if self._closing or self.worker is None or self._on_prewarm is None:
                return
            self._prewarm_running = True
            worker = self.worker
            callback = self._on_prewarm
        try:
            callback(worker)
        except Exception:
            logging.getLogger("sincro.RecognizerExecution").warning(
                "Recognizer prewarm callback failed.",
                exc_info=True,
            )
        finally:
            with self._idle_lock:
                self._prewarm_running = False
                if (
                    not self._closing
                    and self._in_flight == 0
                    and not self._prewarm_pending
                ):
                    self._arm_idle_timer_locked()

    def __run_idle_offload(self, generation: int) -> None:
        """単一推論スレッド上で世代を再検証し、無通信継続時だけ退避コールバックを呼ぶ。"""
        # イベントループ側の要求受付を転送完了まで止めないよう、状態検査だけでロックを解放する。
        # 万一この直後に要求が来ても単一推論スレッドが退避→復帰→推論を直列化する。
        with self._idle_lock:
            self._offload_pending = False
            if (
                self._closing
                or self._in_flight > 0
                or self._prewarm_pending
                or self._prewarm_running
                or generation != self._idle_generation
                or self.worker is None
                or self._on_idle is None
            ):
                return
            self._offload_running = True
            worker = self.worker
            callback = self._on_idle
        try:
            callback(worker)
        except Exception:
            logging.getLogger("sincro.RecognizerExecution").warning(
                "Recognizer idle callback failed.",
                exc_info=True,
            )
        finally:
            with self._idle_lock:
                self._offload_running = False
