# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""Goから届く要求を直列処理し、結果をWebSocketへ返す。接続が受信・応答処理の生存期間を所有する。"""

import asyncio
import logging
from collections.abc import AsyncGenerator, Generator
from contextlib import aclosing
from dataclasses import dataclass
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
    TextProcessorRequest,
    TextProcessorResult,
)


@dataclass(eq=False)
class _PendingRequest:
    """受理済み要求の取消状態を処理開始まで保持する。"""

    request: TextProcessorRequest
    cancelled: bool = False


class TextProcessorWorker:
    """要求ごとの応答生成とWebSocket送信を結ぶ基底処理担当。

    接続ごとに生成され、受信と直列応答を別処理で管理する。いずれかが終われば
    他方を必ず終了させるため、外部APIの応答待ちを接続終了後に残さない。
    """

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
        """確定済み要求を直列処理し、失敗・切断・取消時に両子処理を終了待機する。

        WebSocketの受信・送信失敗と応答生成の例外はサービス入口へ伝える。
        要求の到着待ちとHTTP待機のいずれでも、親の取消で後始末まで完了する。
        """
        self.diagnostic = diagnostic or WebSocketDiagnostics(self.logger)
        self._cancelled = CancelTargets()
        self._session_id: str | None = None
        self._cancel_task: asyncio.Task[None] | None = None
        self._active: tuple[TextProcessorRequest, asyncio.Task[None]] | None = None
        self._pending: list[_PendingRequest] = []
        requests: asyncio.Queue[_PendingRequest] = asyncio.Queue()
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
            # 入口が受ける主原因は確定済み。残る子処理の後始末取消では上書きしない。
            self.diagnostic.accept_failures = False
            await self.__cancel_all(receive_task, process_task)

    async def __receive_requests(
        self,
        ws: WebSocket,
        requests: asyncio.Queue[_PendingRequest],
    ) -> None:
        """受信を継続し、切断や空の不正な要求を進行中の応答処理へ即時に知らせる。"""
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
                    control = PipelineCancelControl.model_validate(root)
                    if self._session_id is None:
                        self._session_id = control.session_id
                    if control.session_id != self._session_id:
                        raise ValueError("Cancel session differs")
                    self._cancelled.add(control)
                    for pending in self._pending:
                        if self._is_cancelled(pending.request):
                            pending.cancelled = True
                    if self._active is not None:
                        request, task = self._active
                        if self._is_cancelled(request):
                            self._cancel_task = task
                            task.cancel()
                    continue
                request = TextProcessorRequest.from_msgpack(pack)
                if self._session_id is None:
                    self._session_id = request.session_id
                if request.session_id != self._session_id:
                    raise ValueError("Request session differs")
            pending = _PendingRequest(request, self._is_cancelled(request))
            requests.put_nowait(pending)
            self._pending.append(pending)

    def _is_cancelled(self, request: TextProcessorRequest) -> bool:
        """確定応答の実行前と実行中で同じ取消対象を照合する。"""
        return self._cancelled.matches(
            request.request_message.speech_id, request.attempt_id
        )

    async def __process_requests(
        self,
        ws: WebSocket,
        requests: asyncio.Queue[_PendingRequest],
    ) -> None:
        """受信順に要求を処理し、応答中でも受信処理の切断を待たせない。"""
        while True:
            pending = await requests.get()
            self._pending.remove(pending)
            request = pending.request
            if pending.cancelled or self._is_cancelled(request):
                self.logger.info(
                    {
                        "event": "conversation_processing",
                        "stage": "queue",
                        "session_id": request.session_id,
                        "speech_id": request.request_message.speech_id,
                        "attempt_id": request.attempt_id,
                        "sequence_id": request.sequence_id,
                        "outcome": "cancelled",
                        "response_time": None,
                        "query_time": 0.0,
                        "ttft_ms": None,
                    }
                )
                continue
            self.diagnostic.ids = {
                "session_id": request.session_id,
                "speech_id": request.request_message.speech_id,
                "sequence_id": request.sequence_id,
                "attempt_id": request.attempt_id,
            }
            if request.confirmed:
                with self.diagnostic.operation("process"):
                    task = asyncio.create_task(self.__process_and_send(ws, request))
                    self._active = (request, task)
                    try:
                        await task
                    except asyncio.CancelledError:
                        # 親の取消は接続終了、子だけの取消は次の要求へ進む。
                        parent = asyncio.current_task()
                        if (
                            parent is None
                            or parent.cancelling()
                            or self._cancel_task is not task
                        ):
                            raise
                    finally:
                        self._active = None
                        if (
                            isinstance(self.diagnostic.error, asyncio.CancelledError)
                            and self._cancel_task is task
                        ):
                            self.diagnostic.error = None
                            self.diagnostic.failure = None
                        self._cancel_task = None

    async def __process_and_send(
        self,
        ws: WebSocket,
        request: TextProcessorRequest,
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
        }
        if self.log_conversation:
            self.logger.info(
                {
                    "event": "conversation_input",
                    **ids,
                    "confirmed": True,
                    "text": request.request_message.message,
                }
            )
        outcome = "incomplete"
        failure: dict[str, object] = {}
        stage = "generate"
        try:
            async with aclosing(self.process_async(request=request)) as responses:
                async for response in responses:
                    stage = "send"
                    with self.diagnostic.operation("send"):
                        await ws.send_bytes(response.to_msgpack())
                    stage = "generate"
                    # 句集約後の初回送信完了を秒単位で記録する。TTFTとは起点を共有する。
                    if response_t < 0:
                        response_t = perf_counter()
                    # 送信に成功した確定だけを完了とする。途中失敗で本文を再出力しない。
                    if response.end_of_response:
                        outcome = "success"
                    self._log_response(response, ids)
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        except Exception as error:
            failure = failure_fields(error)
            outcome = "failed"
            raise
        finally:
            self.logger.info(
                {
                    "event": "conversation_processing",
                    "stage": stage,
                    "peer": "rtc" if stage == "send" else "processor",
                    **failure,
                    **ids,
                    "outcome": outcome,
                    "response_time": response_t - start_t if response_t >= 0 else None,
                    "query_time": perf_counter() - start_t,
                    "ttft_ms": (self._first_token_at - start_t) * 1000
                    if self._first_token_at is not None
                    else None,
                }
            )

    def _log_response(
        self, response: TextProcessorResult, ids: dict[str, object]
    ) -> None:
        """送信済みの応答本文は内容記録が有効な場合だけ記録する。"""
        if self.log_conversation:
            self.logger.info(
                {
                    "event": "conversation_final"
                    if response.end_of_response
                    else "conversation_fragment",
                    **ids,
                    "confirmed": response.end_of_response,
                    "text": response.response_message.message
                    if response.end_of_response
                    else response.voice_text,
                }
            )

    def _mark_first_token(self) -> None:
        """句の集約前に初回の非空トークンの到達時刻を保持する。"""
        if self._first_token_at is None:
            self._first_token_at = perf_counter()

    async def __cancel_all(self, *tasks: asyncio.Task[object]) -> None:
        """全ての子処理を先に取消し、元の例外を隠さず後始末だけを完了する。"""
        for task in tasks:
            task.cancel()
        # 発端の例外はcommunicateから伝播する。失敗済みの子を再送出すると
        # 他方の回収が飛ぶため、ここでは両者の終了を必ず待つ。
        await asyncio.gather(*tasks, return_exceptions=True)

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
