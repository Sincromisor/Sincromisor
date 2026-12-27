"""TextProcessor接続内の投機的生成状態とcommit/discard HTTP制御の直列化を所有する。"""

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from sincro_config.runtime_diagnostics import failure_fields
from sincro_models import (
    PipelineCancelControl,
    PipelineCommitControl,
    PipelineSpeculativeFailed,
    SpeculativeFailureReason,
    TextProcessorRequest,
    TextProcessorResult,
)

from .mastra_client import MastraResponseError

_MAX_COMPLETED_SPECULATIVE = 16


@dataclass(eq=False)
class PendingRequest:
    """受理済み要求の取消・確定昇格状態を処理開始まで保持する。"""

    request: TextProcessorRequest
    cancelled: bool = False
    promoted: bool = False


@dataclass(eq=False)
class ActiveSpeculative:
    """実行中の投機試行についてHTTP 200到達と採用済み状態を追跡する。"""

    request: TextProcessorRequest
    response_started: asyncio.Event = field(default_factory=asyncio.Event)
    finished: asyncio.Event = field(default_factory=asyncio.Event)
    committed: bool = False


def normalize_speculative_failure_reason(error: Exception) -> SpeculativeFailureReason:
    """生成段階の例外をPipelineSpeculativeFailedの固定理由語彙へ正規化する。"""
    if isinstance(error, MastraResponseError):
        if error.reason in {
            "remote_error",
            "remote_abort",
            "invalid_stream",
            "unexpected_eof",
        }:
            return error.reason  # type: ignore[return-value]  # reason: Literal集合との一致を直前で検証済み。
        return "failed"
    fields = failure_fields(error)
    if fields.get("reason") == "timeout":
        return "timeout"
    return "failed"


def build_queue_cancelled_log(request: TextProcessorRequest) -> dict[str, object]:
    """待機中に取消されたTextProcessor要求の終了ログ項目を組み立てる。"""
    return {
        "event": "conversation_processing",
        "stage": "queue",
        "peer": "processor",
        "session_id": request.session_id,
        "speech_id": request.request_message.speech_id,
        "sequence_id": request.sequence_id,
        "attempt_id": request.attempt_id,
        "speculative": not request.confirmed,
        "outcome": "cancelled",
        "response_time": None,
        "query_time": 0.0,
        "ttft_ms": None,
    }


def build_speculative_failed_frame(
    request: TextProcessorRequest,
    error: Exception,
) -> bytes:
    """未コミット投機の生成失敗通知フレームをmsgpack形式で生成する。"""
    return PipelineSpeculativeFailed(
        control="speculative_failed",
        session_id=request.session_id,
        speech_id=request.request_message.speech_id,
        attempt_id=request.attempt_id,
        reason=normalize_speculative_failure_reason(error),
    ).to_msgpack()


def build_processing_log(
    *,
    stage: str,
    ids: dict[str, object],
    failure: dict[str, object],
    outcome: str,
    start_t: float,
    response_t: float,
    first_token_at: float | None,
    now_t: float,
) -> dict[str, object]:
    """TextProcessor要求の処理結果ログ項目を組み立てる。"""
    return {
        "event": "conversation_processing",
        "stage": stage,
        "peer": "rtc" if stage == "send" else "processor",
        **failure,
        **ids,
        "outcome": outcome,
        "response_time": response_t - start_t if response_t >= 0 else None,
        "query_time": now_t - start_t,
        "ttft_ms": (first_token_at - start_t) * 1000
        if first_token_at is not None
        else None,
    }


def build_response_log(
    response: TextProcessorResult,
    ids: dict[str, object],
) -> dict[str, object]:
    """対話本文ログが有効なときに記録する応答断片・確定本文のログ項目を組み立てる。"""
    return {
        "event": "conversation_final"
        if response.end_of_response
        else "conversation_fragment",
        **ids,
        "confirmed": response.end_of_response,
        "text": response.response_message.message
        if response.end_of_response
        else response.voice_text,
    }


class SpeculativeTracker:
    """接続内の未コミット投機試行とAgentServer向けcommit/discard制御タスクを直列管理する。"""

    def __init__(
        self,
        commit_fn: Callable[[TextProcessorRequest], Awaitable[bool]],
        discard_fn: Callable[[TextProcessorRequest], Awaitable[bool]],
    ) -> None:
        self._commit_fn = commit_fn
        self._discard_fn = discard_fn
        self._active: ActiveSpeculative | None = None
        self._completed: OrderedDict[tuple[int, int], TextProcessorRequest] = (
            OrderedDict()
        )
        self._control_tasks: list[asyncio.Task[object]] = []

    def begin_active(self, request: TextProcessorRequest) -> ActiveSpeculative:
        """実行中の投機試行を登録する。"""
        active = ActiveSpeculative(request=request)
        self._active = active
        return active

    def end_active(
        self, active: ActiveSpeculative, *, completed_normally: bool
    ) -> None:
        """実行中投機の終了を記録し、未コミット正常完了ならステージング追跡へ移す。"""
        active.finished.set()
        if self._active is active:
            self._active = None
        if completed_normally and not active.committed:
            key = (active.request.request_message.speech_id, active.request.attempt_id)
            self._completed[key] = active.request
            while len(self._completed) > _MAX_COMPLETED_SPECULATIVE:
                self._completed.popitem(last=False)

    def handle_commit(
        self,
        control: PipelineCommitControl,
        pending_list: list[PendingRequest],
    ) -> None:
        """commit制御をキュー未開始昇格・実行中予約・完了済みコミットのいずれかへ適用する。"""
        for pending in pending_list:
            req = pending.request
            if (
                not req.confirmed
                and not pending.cancelled
                and req.request_message.speech_id == control.speech_id
                and req.attempt_id == control.attempt_id
            ):
                pending.promoted = True
                return
        if self._active is not None:
            req = self._active.request
            if (
                req.request_message.speech_id == control.speech_id
                and req.attempt_id == control.attempt_id
            ):
                if not self._active.committed:
                    self._active.committed = True
                    self._spawn_control(self._commit_after_started(self._active))
                return
        key = (control.speech_id, control.attempt_id)
        completed = self._completed.pop(key, None)
        if completed is not None:
            self._spawn_control(self._commit_fn(completed))

    def handle_cancel(self, control: PipelineCancelControl) -> None:
        """完了済みの未コミット投機がキャンセルされた場合に明示discardを送る。"""
        matched = [
            key
            for key in self._completed
            if key[0] == control.speech_id
            and (control.attempt_id is None or key[1] == control.attempt_id)
        ]
        for key in matched:
            req = self._completed.pop(key)
            self._spawn_control(self._discard_fn(req))

    async def wait_pending_controls(self) -> None:
        """次の要求処理を開始する前に、進行中のcommit/discard HTTP呼び出しを完了させる。"""
        while self._control_tasks:
            tasks = list(self._control_tasks)
            self._control_tasks.clear()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def close(self) -> None:
        """接続終了時に残存制御タスクをキャンセルして回収する。"""
        tasks = list(self._control_tasks)
        self._control_tasks.clear()
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    def _spawn_control(self, coro: Awaitable[object]) -> None:
        task = asyncio.create_task(self._run_control(coro))
        self._control_tasks.append(task)
        task.add_done_callback(
            lambda done: (
                self._control_tasks.remove(done)
                if done in self._control_tasks
                else None
            )
        )

    async def _run_control(self, coro: Awaitable[object]) -> None:
        await coro

    async def _commit_after_started(self, active: ActiveSpeculative) -> None:
        """HTTP 200応答ヘッダー到達または終了まで待ってからcommitを送信し、先着レースを防ぐ。"""
        started = asyncio.create_task(active.response_started.wait())
        finished = asyncio.create_task(active.finished.wait())
        try:
            await asyncio.wait((started, finished), return_when=asyncio.FIRST_COMPLETED)
        finally:
            started.cancel()
            finished.cancel()
            await asyncio.gather(started, finished, return_exceptions=True)
        if active.response_started.is_set():
            await self._commit_fn(active.request)
