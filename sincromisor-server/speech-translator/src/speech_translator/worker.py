"""排他推論ワーカーと入力蓄積・増分出力の調停。"""

import asyncio
import logging
import math
from collections.abc import AsyncGenerator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

from anyio import CancelScope
from sincro_models import SpeechTranslatorInitializeRequest

from .engine import EngineOutput, TranslationEngine, TranslationSession

LOGGER = logging.getLogger("sincro.SpeechTranslator")

# 16kHzモノラルs16leの0.1秒分と、遅延判定用の毎秒バイト数。
STEP_BYTES = 3200
BYTES_PER_SECOND = 32000
LATE_ENTER_SECONDS = 5.0
LATE_EXIT_SECONDS = 2.0


class TranslatorBusyError(Exception):
    """前のセッションの解放待ちが上限を超えた。"""


class SessionWorker:
    """推論スレッド上でセッションを保持し、イベントループから操作を待機する。"""

    def __init__(self, executor: ThreadPoolExecutor, engine: TranslationEngine) -> None:
        self._executor = executor
        self._engine = engine
        self._session: TranslationSession | None = None
        self._text = ""

    def _open(self, request: SpeechTranslatorInitializeRequest) -> None:
        self._engine.ensure_ready()
        self._session = self._engine.open(request)

    async def open(self, request: SpeechTranslatorInitializeRequest) -> None:
        """初期化を専用スレッドに投入する。"""
        await asyncio.get_running_loop().run_in_executor(
            self._executor, self._open, request
        )

    def _process(self, pcm: bytes | None) -> EngineOutput:
        if self._session is None:
            raise RuntimeError("Session not initialized")
        output = self._session.finish() if pcm is None else self._session.step(pcm)
        # 既送出の文字列は取り消せないため、確定済み接頭辞の変更は推論異常となる。
        if not output.text.startswith(self._text):
            raise ValueError("Engine changed emitted text")
        delta = output.text[len(self._text) :]
        self._text = output.text
        return EngineOutput(delta, output.audio_pcm)

    async def process(self, pcm: bytes | None) -> EngineOutput:
        """音声投入またはfinishを実行し、全文を未送出増分に変換する。"""
        return await asyncio.get_running_loop().run_in_executor(
            self._executor, self._process, pcm
        )

    def _close(self) -> None:
        if self._session is not None:
            session, self._session = self._session, None
            session.close()

    async def close(self) -> None:
        """先行推論の終了後に同じスレッドでセッションを一度解放する。"""
        await asyncio.get_running_loop().run_in_executor(self._executor, self._close)


class TranslatorWorker:
    """接続とアイドル退避を直列化するロックと、全セッション共通の専用スレッドを所有する。"""

    def __init__(
        self,
        engine: TranslationEngine,
        busy_timeout: float = 3.0,
        *,
        idle_offload_seconds: float = 0.0,
    ) -> None:
        if not math.isfinite(idle_offload_seconds) or idle_offload_seconds < 0:
            raise ValueError(
                "idle_offload_seconds must be a finite non-negative number"
            )
        self._engine = engine
        self._timeout = busy_timeout
        self._idle_offload_seconds = float(idle_offload_seconds)
        self._lock = asyncio.Lock()
        self._executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="translator"
        )
        self._idle_handle: asyncio.TimerHandle | None = None
        self._idle_task: asyncio.Task[None] | None = None
        self._idle_generation = 0
        self._closing = False

    @property
    def busy(self) -> bool:
        """初期化・推論・終了・退避処理中の占有状態を返す。"""
        return self._lock.locked()

    def start(self) -> None:
        """イベントループ開始時に初回アイドルタイマーを設定する。"""
        self._arm_idle_timer()

    @asynccontextmanager
    async def session(
        self, request: SpeechTranslatorInitializeRequest
    ) -> AsyncGenerator[SessionWorker]:
        """排他権を取得し、初期化失敗や切断を含め解放完了まで保持する。"""
        if self._closing:
            raise RuntimeError("Translator worker is shutting down")
        # セッション待機中に新たなアイドル退避が発火しないよう世代を進めてタイマーを止める。
        self._idle_generation += 1
        self._cancel_idle_timer()
        try:
            await asyncio.wait_for(self._lock.acquire(), self._timeout)
        except TimeoutError:
            raise TranslatorBusyError from None
        if self._closing:
            self._lock.release()
            raise RuntimeError("Translator worker is shutting down")
        worker = SessionWorker(self._executor, self._engine)
        try:
            await worker.open(request)
            yield worker
        finally:
            # 初期化や推論の待機がキャンセルされても、実行中の同期処理は継続する。
            # 同じ実行器へcloseを投入することで、完了前に排他権を渡さない。
            cleanup = asyncio.create_task(worker.close())
            cancelled = False
            try:
                # ASGIのキャンセルスコープと通常のasyncioキャンセルの両方から解放処理を保護する。
                with CancelScope(shield=True):
                    while not cleanup.done():
                        try:
                            await asyncio.shield(cleanup)
                        except asyncio.CancelledError:
                            cancelled = True
                if cancelled:
                    raise asyncio.CancelledError
            finally:
                self._lock.release()
                self._arm_idle_timer()

    def _cancel_idle_timer(self) -> None:
        if self._idle_handle is not None:
            self._idle_handle.cancel()
            self._idle_handle = None

    def _arm_idle_timer(self) -> None:
        self._cancel_idle_timer()
        if (
            self._closing
            or self._idle_offload_seconds <= 0
            or self._lock.locked()
            or self._idle_task is not None
        ):
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        generation = self._idle_generation
        self._idle_handle = loop.call_later(
            self._idle_offload_seconds,
            self._on_idle_timer,
            generation,
        )

    def _on_idle_timer(self, generation: int) -> None:
        self._idle_handle = None
        if (
            self._closing
            or generation != self._idle_generation
            or self._lock.locked()
            or self._idle_task is not None
        ):
            return
        self._idle_task = asyncio.create_task(self._run_idle_offload(generation))

    async def _run_idle_offload(self, generation: int) -> None:
        """排他ロックと単一推論スレッド上で安全にCPU退避を実行する。"""
        if self._closing or generation != self._idle_generation or self._lock.locked():
            self._idle_task = None
            return
        await self._lock.acquire()
        try:
            if self._closing or generation != self._idle_generation:
                return
            offload = asyncio.get_running_loop().run_in_executor(
                self._executor, self._engine.offload_to_cpu
            )
            cleanup = asyncio.gather(offload, return_exceptions=True)
            with CancelScope(shield=True):
                while not cleanup.done():
                    try:
                        await asyncio.shield(cleanup)
                    except asyncio.CancelledError:
                        continue
            # 完了した Future の例外はログへ記録し、イベントループを落とさない。
            if not offload.cancelled():
                exc = offload.exception()
                if exc is not None:
                    LOGGER.warning(
                        "Translator idle CPU offload failed.",
                        exc_info=(type(exc), exc, exc.__traceback__),
                    )
        finally:
            self._lock.release()
            self._idle_task = None

    async def aclose(self) -> None:
        """アイドルタイマー停止と進行中セッション・退避の完了回収を終えてから専用スレッドを閉じる。"""
        self._closing = True
        self._idle_generation += 1
        self._cancel_idle_timer()
        try:
            task = self._idle_task
            if task is not None and not task.done():
                wait_task = asyncio.gather(task, return_exceptions=True)
                with CancelScope(shield=True):
                    while not wait_task.done():
                        try:
                            await asyncio.shield(wait_task)
                        except asyncio.CancelledError:
                            continue
            # 進行中セッションの解放（worker.close）が executor を使い切るまで排他ロックで待つ。
            acquired = False
            with CancelScope(shield=True):
                while not acquired:
                    try:
                        await asyncio.shield(self._lock.acquire())
                        acquired = True
                    except asyncio.CancelledError:
                        continue
            self._lock.release()
        finally:
            self._executor.shutdown(wait=True)

    def shutdown(self) -> None:
        """同期終了入口。タイマーを解除して専用スレッドの終了を待つ。"""
        self._closing = True
        self._idle_generation += 1
        self._cancel_idle_timer()
        self._executor.shutdown(wait=True)


class InputBuffer:
    """受信済み未処理PCMの長さと遅延状態をイベントループ上で管理する。"""

    def __init__(self) -> None:
        self.pending_bytes = 0
        self.late = False

    def update_late(self) -> bool | None:
        """未処理入力秒数のヒステリシスを評価し、遷移時だけ値を返す。"""
        seconds = self.pending_bytes / BYTES_PER_SECOND
        if not self.late and seconds > LATE_ENTER_SECONDS:
            self.late = True
            return True
        if self.late and seconds < LATE_EXIT_SECONDS:
            self.late = False
            return False
        return None
