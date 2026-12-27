"""単一推論スレッド上でアイドル CPU 退避と先読み GPU 復帰を調停するスケジューラ。

タイマースレッドからはモデルへ直接触れず、すべての状態遷移を単一ロックで保護したうえで
退避・復帰コールバックを所有元 `ThreadPoolExecutor` へ直列投入する。
"""

import logging
import math
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from threading import Lock, Timer, current_thread
from typing import Literal

from .recognizer_worker import RecognitionModel

LOGGER = logging.getLogger("sincro.RecognizerExecution")

type OffloadScheduleStatus = Literal["accepted", "busy", "noop"]


@dataclass(frozen=True)
class IdleLifecycleConfig:
    """共有認識モデルのアイドル退避・先読み復帰の実行条件。"""

    timeout_seconds: float | None = None
    on_idle: Callable[[RecognitionModel], object] | None = None
    on_prewarm: Callable[[RecognitionModel], object] | None = None

    def normalized_timeout(self) -> float | None:
        """有限かつ正のアイドル秒数だけを返し、0 以下または未指定は None へ正規化する。"""
        if self.timeout_seconds is None:
            return None
        if not math.isfinite(self.timeout_seconds) or self.timeout_seconds < 0:
            raise ValueError("Idle timeout must be a finite non-negative number.")
        return float(self.timeout_seconds) if self.timeout_seconds > 0 else None


class IdleOffloadScheduler:
    """無通信タイマー・世代・重複抑止フラグを一元管理し退避と先読み復帰を投入する。"""

    def __init__(
        self,
        executor: ThreadPoolExecutor,
        get_worker: Callable[[], RecognitionModel | None],
        config: IdleLifecycleConfig,
    ) -> None:
        self._executor = executor
        self._get_worker = get_worker
        self._timeout_seconds = config.normalized_timeout()
        self._on_idle = config.on_idle
        self._on_prewarm = config.on_prewarm
        self._lock = Lock()
        # 以下のタイマー・世代・実行中・先読み・退避状態はすべて self._lock で保護する。
        self._timer: Timer | None = None
        self._timers: set[Timer] = set()
        self._generation = 0
        self._in_flight = 0
        self._prewarm_pending = False
        self._prewarm_running = False
        self._offload_pending = False
        self._offload_running = False
        self._closing = False

    @property
    def tracked_timer_count(self) -> int:
        """現在追跡中のタイマースレッド数を返す（回収漏れ検証用）。"""
        with self._lock:
            return len(self._timers)

    def is_busy(self) -> bool:
        """主実行スレッドに推論・先読み・退避のいずれかが稼働または待機中かを返す。"""
        with self._lock:
            return (
                self._closing
                or self._in_flight > 0
                or self._prewarm_pending
                or self._prewarm_running
                or self._offload_pending
                or self._offload_running
            )

    def arm_initial(self) -> None:
        """モデル初期化完了後に初回アイドルタイマーを武装する。"""
        with self._lock:
            self._arm_timer_locked()

    def begin_request(self) -> None:
        """推論要求の受付を記録し、完了までアイドル退避が発火しないよう世代を進める。"""
        with self._lock:
            if self._closing:
                raise RuntimeError("Recognizer is closed.")
            self._in_flight += 1
            self._generation += 1
            self._cancel_timer_locked()

    def end_request(self) -> None:
        """推論要求の完了を記録し、稼働中要求がゼロになった時点でタイマーを再武装する。"""
        with self._lock:
            self._in_flight = max(0, self._in_flight - 1)
            if self._in_flight == 0:
                self._arm_timer_locked()

    def schedule_prewarm(self) -> bool:
        """共有モデルの先読み復帰を単一推論スレッドへ非同期投入する。"""
        with self._lock:
            if (
                self._closing
                or self._get_worker() is None
                or self._on_prewarm is None
                or self._prewarm_pending
                or self._prewarm_running
            ):
                return False
            self._generation += 1
            self._cancel_timer_locked()
            self._prewarm_pending = True
            try:
                self._executor.submit(self._run_prewarm)
            except RuntimeError:
                self._prewarm_pending = False
                if self._in_flight == 0:
                    self._arm_timer_locked()
                return False
            return True

    def cancel_pending_offload(self) -> None:
        """新規 WebSocket 接続の受理時に、未開始の即時退避ジョブを無効化する。"""
        with self._lock:
            if self._offload_pending:
                self._generation += 1

    def schedule_idle_offload_now(self) -> OffloadScheduleStatus:
        """推論・先読み非稼働時だけ即時 CPU 退避を単一推論スレッドへ投入する。"""
        with self._lock:
            if (
                self._closing
                or self._get_worker() is None
                or self._on_idle is None
                or self._timeout_seconds is None
                or self._offload_pending
                or self._offload_running
            ):
                return "noop"
            if self._in_flight > 0 or self._prewarm_pending or self._prewarm_running:
                return "busy"
            self._generation += 1
            generation = self._generation
            self._cancel_timer_locked()
            self._offload_pending = True
            try:
                self._executor.submit(self._run_idle_offload, generation)
            except RuntimeError:
                self._offload_pending = False
                return "noop"
            return "accepted"

    def close_and_join_timers(self) -> None:
        """終了状態へ遷移し、すべてのタイマースレッドを停止・完了回収する。"""
        with self._lock:
            self._closing = True
            self._cancel_timer_locked()
            timers = list(self._timers)
            self._timers.clear()
        for timer in timers:
            timer.cancel()
        me = current_thread()
        for timer in timers:
            if timer.is_alive() and timer is not me:
                timer.join(timeout=5.0)

    def _cancel_timer_locked(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        # キャンセル済みで終了したタイマー参照を回収し、長期稼働での蓄積を防ぐ。
        self._timers = {t for t in self._timers if t.is_alive()}

    def _arm_timer_locked(self) -> None:
        self._cancel_timer_locked()
        if (
            self._closing
            or self._in_flight > 0
            or self._prewarm_pending
            or self._prewarm_running
            or self._timeout_seconds is None
            or self._on_idle is None
        ):
            return
        generation = self._generation
        timer_holder: list[Timer] = []

        def _fire() -> None:
            try:
                self._schedule_idle_offload(generation)
            finally:
                with self._lock:
                    if timer_holder:
                        self._timers.discard(timer_holder[0])

        timer = Timer(self._timeout_seconds, _fire)
        timer.daemon = True
        timer_holder.append(timer)
        self._timer = timer
        self._timers.add(timer)
        timer.start()

    def _schedule_idle_offload(self, generation: int) -> None:
        with self._lock:
            if (
                self._closing
                or self._in_flight > 0
                or self._prewarm_pending
                or self._prewarm_running
                or self._offload_pending
                or self._offload_running
                or generation != self._generation
            ):
                return
            self._timer = None
            self._offload_pending = True
            try:
                self._executor.submit(self._run_idle_offload, generation)
            except RuntimeError:
                self._offload_pending = False

    def _run_prewarm(self) -> None:
        """単一推論スレッド上で先読み復帰を実行し、完了後にアイドルタイマーを再武装する。"""
        with self._lock:
            self._prewarm_pending = False
            worker = self._get_worker()
            if self._closing or worker is None or self._on_prewarm is None:
                return
            self._prewarm_running = True
            callback = self._on_prewarm
        try:
            callback(worker)
        except Exception:
            LOGGER.warning("Recognizer prewarm callback failed.", exc_info=True)
        finally:
            with self._lock:
                self._prewarm_running = False
                if (
                    not self._closing
                    and self._in_flight == 0
                    and not self._prewarm_pending
                ):
                    self._arm_timer_locked()

    def _run_idle_offload(self, generation: int) -> None:
        """単一推論スレッド上で世代を再検証し、無通信継続時だけ退避コールバックを呼ぶ。"""
        # イベントループ側の要求受付を転送完了まで止めないよう、状態検査だけでロックを解放する。
        with self._lock:
            self._offload_pending = False
            worker = self._get_worker()
            if (
                self._closing
                or self._in_flight > 0
                or self._prewarm_pending
                or self._prewarm_running
                or generation != self._generation
                or worker is None
                or self._on_idle is None
            ):
                return
            self._offload_running = True
            callback = self._on_idle
        try:
            callback(worker)
        except Exception:
            LOGGER.warning("Recognizer idle callback failed.", exc_info=True)
        finally:
            with self._lock:
                self._offload_running = False
