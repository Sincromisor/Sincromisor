# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""Goから届く要求を直列処理し、結果をWebSocketへ返す。接続が受信・応答処理の生存期間を所有する。"""

import asyncio
import logging
from collections.abc import AsyncGenerator, Callable, Generator
from contextlib import aclosing
from logging import Logger
from time import perf_counter

import msgpack
from fastapi import WebSocket
from sincro_config import SincromisorLoggerConfig
from sincro_config.runtime_diagnostics import failure_fields
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import (
    CancelTargets,
    PipelineCancelControl,
    PipelineCommitControl,
    PipelineSpeculativeFailed,
    TextProcessorRequest,
    TextProcessorResult,
)

from ..recognized_input import decode_recognized_input
from ..speculative_control import (
    ActiveSpeculative,
    PendingRequest,
    SpeculativeTracker,
    build_processing_log,
    build_queue_cancelled_log,
    build_response_log,
    build_speculative_failed_frame,
)


class TextProcessorWorker:
    """要求ごとの応答生成とWebSocket送信を結ぶ基底処理担当。

    接続ごとに生成され、受信と直列応答を別処理で管理する。いずれかが終われば
    他方を必ず終了させるため、外部APIの応答待ちを接続終了後に残さない。
    """

    # 投機的生成（confirmed=False）は対応ワーカーのみ実行し、非対応時は失敗通知を返す。
    supports_speculative: bool = False

    def __init__(self) -> None:
        """接続ごとの話者情報と、処理時間の記録先を初期化する。"""
        self.logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        # 要求ごとの初回トークン時刻（単調時計の秒）。未到達は None。
        self._first_token_at: float | None = None
        self.log_conversation = SincromisorLoggerConfig.conversation_enabled()
        self.message_type: str = "system"
        self.speaker_id: str = "system"
        self.speaker_name: str = "Glorious AI"

    async def communicate(
        self, ws: WebSocket, diagnostic: WebSocketDiagnostics | None = None
    ) -> None:
        """確定済み・投機要求を直列処理し、失敗・切断・取消時に両子処理を終了待機する。"""
        self.diagnostic = diagnostic or WebSocketDiagnostics(self.logger)
        self._cancelled = CancelTargets()
        self._session_id: str | None = None
        self._cancel_task: asyncio.Task[None] | None = None
        self._active: tuple[TextProcessorRequest, asyncio.Task[None]] | None = None
        self._pending: list[PendingRequest] = []
        self._speculative = SpeculativeTracker(
            self._commit_speculative, self._discard_speculative
        )
        requests: asyncio.Queue[PendingRequest] = asyncio.Queue()
        receive_task = asyncio.create_task(self.__receive_requests(ws, requests))
        process_task = asyncio.create_task(self.__process_requests(ws, requests))
        try:
            with self.diagnostic.operation("process"):
                done, _ = await asyncio.wait(
                    (receive_task, process_task),
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in done:
                    task.result()
        finally:
            self.diagnostic.accept_failures = False
            await self.__cancel_all(receive_task, process_task)
            await self._speculative.close()

    async def __receive_requests(
        self,
        ws: WebSocket,
        requests: asyncio.Queue[PendingRequest],
    ) -> None:
        """受信を継続し、取消・採用制御と通常要求を進行中の応答処理へ即時に伝える。"""
        while True:
            with self.diagnostic.operation("receive"):
                pack = await ws.receive_bytes()
            with self.diagnostic.operation("decode"):
                if not pack:
                    raise ValueError("Empty text processor request.")
                root = msgpack.unpackb(pack)
                if not isinstance(root, dict):
                    raise TypeError("Expected request map")
                if "control" in root:
                    self._handle_control_frame(root)
                    continue
                request = decode_recognized_input(pack, self.logger)
                self._validate_session_id(request.session_id, "Request session differs")
            pending = PendingRequest(request, self._is_cancelled(request))
            requests.put_nowait(pending)
            self._pending.append(pending)

    def _validate_session_id(self, session_id: str, message: str) -> None:
        if self._session_id is None:
            self._session_id = session_id
        if session_id != self._session_id:
            raise ValueError(message)

    def _handle_control_frame(self, root: dict[object, object]) -> None:
        control_kind = root.get("control")
        if control_kind == "cancel":
            control = PipelineCancelControl.model_validate(root)
            self._validate_session_id(control.session_id, "Cancel session differs")
            self._cancelled.add(control)
            for pending in self._pending:
                if self._is_cancelled(pending.request):
                    pending.cancelled = True
            if self._active is not None:
                request, task = self._active
                if self._is_cancelled(request):
                    self._cancel_task = task
                    task.cancel()
            self._speculative.handle_cancel(control)
            return
        if control_kind == "commit":
            commit = PipelineCommitControl.model_validate(root)
            self._validate_session_id(commit.session_id, "Commit session differs")
            self._speculative.handle_commit(commit, self._pending)
            return
        raise ValueError("Unknown text processor control frame")

    def _is_cancelled(self, request: TextProcessorRequest) -> bool:
        """確定・投機応答の実行前と実行中で同じ取消対象を照合する。"""
        return self._cancelled.matches(
            request.request_message.speech_id, request.attempt_id
        )

    async def __process_requests(
        self,
        ws: WebSocket,
        requests: asyncio.Queue[PendingRequest],
    ) -> None:
        """受信順に要求を処理し、次要求開始前に先行のcommit/discard完了を待ち合わせる。"""
        while True:
            pending = await requests.get()
            request = pending.request
            if pending.cancelled or self._is_cancelled(request):
                self._pending.remove(pending)
                self._log_queue_cancelled(request)
                continue
            if not request.confirmed and not self.supports_speculative:
                self._pending.remove(pending)
                # Go側が未対応の試行を採用せず確定要求を再送できるよう通知する。
                with self.diagnostic.operation("send"):
                    await ws.send_bytes(
                        PipelineSpeculativeFailed(
                            control="speculative_failed",
                            session_id=request.session_id,
                            speech_id=request.request_message.speech_id,
                            attempt_id=request.attempt_id,
                            reason="failed",
                        ).to_msgpack()
                    )
                continue
            # 完了済み投機のcommit/discardが次要求のPOST /streamに追い越されないよう直列化する。
            # _pendingへ残したまま待機し、待機中に届いたcommitによる昇格を取りこぼさない。
            await self._speculative.wait_pending_controls()
            self._pending.remove(pending)
            if pending.cancelled or self._is_cancelled(request):
                self._log_queue_cancelled(request)
                continue
            self.diagnostic.ids = {
                "session_id": request.session_id,
                "speech_id": request.request_message.speech_id,
                "sequence_id": request.sequence_id,
                "attempt_id": request.attempt_id,
            }
            speculative = (not request.confirmed) and (not pending.promoted)
            # _pending除去と同一の同期ステップでbegin_activeを登録し、子タスク起動前のcommit欠落を防ぐ。
            active_spec: ActiveSpeculative | None = (
                self._speculative.begin_active(request) if speculative else None
            )
            with self.diagnostic.operation("process"):
                task = asyncio.create_task(
                    self.__process_and_send(
                        ws, request, speculative=speculative, active_spec=active_spec
                    )
                )
                self._active = (request, task)
                try:
                    await task
                except asyncio.CancelledError:
                    parent = asyncio.current_task()
                    if (
                        parent is None
                        or parent.cancelling()
                        or self._cancel_task is not task
                    ):
                        raise
                finally:
                    if active_spec is not None and not active_spec.finished.is_set():
                        self._speculative.end_active(
                            active_spec, completed_normally=False
                        )
                    self._active = None
                    if (
                        isinstance(self.diagnostic.error, asyncio.CancelledError)
                        and self._cancel_task is task
                    ):
                        self.diagnostic.error = None
                        self.diagnostic.failure = None
                    self._cancel_task = None

    def _log_queue_cancelled(self, request: TextProcessorRequest) -> None:
        self.logger.info(build_queue_cancelled_log(request))

    async def __process_and_send(
        self,
        ws: WebSocket,
        request: TextProcessorRequest,
        *,
        speculative: bool,
        active_spec: ActiveSpeculative | None,
    ) -> None:
        """応答の送信と終了記録を一つの取消可能な処理として所有する。"""
        start_t = perf_counter()
        self._first_token_at = None
        response_t = -1.0
        ids: dict[str, object] = {
            "session_id": request.session_id,
            "speech_id": request.request_message.speech_id,
            "sequence_id": request.sequence_id,
            "attempt_id": request.attempt_id,
            "speculative": speculative,
        }
        if self.log_conversation:
            self.logger.info(
                {
                    "event": "conversation_input",
                    **ids,
                    "confirmed": request.confirmed,
                    "text": request.request_message.message,
                }
            )
        outcome = "incomplete"
        failure: dict[str, object] = {}
        stage = "generate"
        completed_normally = False
        try:
            gen = self._open_response_stream(request, active_spec)
            async with aclosing(gen) as responses:
                async for response in responses:
                    stage = "send"
                    with self.diagnostic.operation("send"):
                        await ws.send_bytes(response.to_msgpack())
                    stage = "generate"
                    if response_t < 0:
                        response_t = perf_counter()
                    if response.end_of_response:
                        outcome = "success"
                        completed_normally = True
                    self._log_response(response, ids)
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        except Exception as error:
            failure = failure_fields(error)
            outcome = "failed"
            # 未コミット投機かつ生成段階の失敗だけは接続を維持し、Goへ通常フォールバックを促す。
            if (
                active_spec is not None
                and not active_spec.committed
                and stage == "generate"
            ):
                with self.diagnostic.operation("send"):
                    await ws.send_bytes(build_speculative_failed_frame(request, error))
                self.diagnostic.error = None
                self.diagnostic.failure = None
                return
            raise
        finally:
            if active_spec is not None:
                self._speculative.end_active(
                    active_spec, completed_normally=completed_normally
                )
            self.logger.info(
                build_processing_log(
                    stage=stage,
                    ids=ids,
                    failure=failure,
                    outcome=outcome,
                    start_t=start_t,
                    response_t=response_t,
                    first_token_at=self._first_token_at,
                    now_t=perf_counter(),
                )
            )

    def _open_response_stream(
        self,
        request: TextProcessorRequest,
        active_spec: ActiveSpeculative | None,
    ) -> AsyncGenerator[TextProcessorResult]:
        if active_spec is None:
            return self.process_async(request=request)
        return self.process_speculative_async(
            request=request,
            speculative_id=f"{request.session_id}:{request.attempt_id}",
            on_response_started=active_spec.response_started.set,
        )

    def _log_response(
        self, response: TextProcessorResult, ids: dict[str, object]
    ) -> None:
        """送信済みの応答本文は内容記録が有効な場合だけ記録する。"""
        if self.log_conversation:
            self.logger.info(build_response_log(response, ids))

    def _mark_first_token(self) -> None:
        """句の集約前に初回の非空トークンの到達時刻を保持する。"""
        if self._first_token_at is None:
            self._first_token_at = perf_counter()

    async def __cancel_all(self, *tasks: asyncio.Task[object]) -> None:
        """全ての子処理を先に取消し、元の例外を隠さず後始末だけを完了する。"""
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _commit_speculative(self, request: TextProcessorRequest) -> bool:
        """サブクラスが投機試行の会話履歴を確定保存するためのフック。"""
        return False

    async def _discard_speculative(self, request: TextProcessorRequest) -> bool:
        """サブクラスが投機試行のステージング履歴を明示破棄するためのフック。"""
        return False

    async def process_speculative_async(
        self,
        request: TextProcessorRequest,
        *,
        speculative_id: str,
        on_response_started: Callable[[], None],
    ) -> AsyncGenerator[TextProcessorResult]:
        """投機要求用の非同期生成フック。既定では通常生成へ委譲する。"""
        del speculative_id
        on_response_started()
        async with aclosing(self.process_async(request=request)) as responses:
            async for response in responses:
                yield response

    async def process_async(
        self,
        request: TextProcessorRequest,
    ) -> AsyncGenerator[TextProcessorResult]:
        """同期実装を既存の処理契約のまま非同期WebSocket処理へ接続する。"""
        for response in self.process(request=request):
            yield response

    def process(
        self,
        request: TextProcessorRequest,
    ) -> Generator[TextProcessorResult]:
        """同期実装用の既定応答として、認識本文をそのまま確定する。"""
        response: TextProcessorResult = TextProcessorResult.from_request(
            message_type=self.message_type,
            speaker_id=self.speaker_id,
            speaker_name=self.speaker_name,
            request=request,
        )
        if response.append_response_message(request.request_message.message):
            yield response
        response.finalize()
        yield response
