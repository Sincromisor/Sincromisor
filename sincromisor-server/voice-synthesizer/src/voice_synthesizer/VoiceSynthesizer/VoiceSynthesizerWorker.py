# ruff: noqa: N999  # reason: 既存の公開import名を維持する。
"""会話増分を接続内の要求番号へ結び、完成を待たずPCM区間を返す。"""

import asyncio
import logging
from dataclasses import dataclass
from threading import Event

import msgpack
from fastapi import WebSocket
from sincro_config import ServiceDiscoveryReferrer
from sincro_config.runtime_diagnostics import failure_fields
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import (
    CancelTargets,
    PipelineCancelControl,
    TextProcessorResult,
    VoiceSynthesizerChunk,
    VoiceSynthesizerRequest,
)
from voice_synthesizer.analyzer_client import AnalyzerClientConfig
from voice_synthesizer.cache_policy import DEFAULT_CACHE_POLICY, CachePolicy
from voice_synthesizer.cache_writer import VoiceCacheWriter
from voice_synthesizer.local_engine import LocalEngine
from voice_synthesizer.stream_delivery import SEND_TIMEOUT_SECONDS, deliver_stream
from voice_synthesizer.voice_stream import StreamContext

from .VoiceCacheManager import VoiceCacheManager


@dataclass(eq=False)
class _PendingSynthesis:
    """受理済み要求はFIFOの取消履歴から対象が退避しても取消状態を保持する。"""

    result: TextProcessorResult
    cancelled: bool = False


class VoiceSynthesizerWorker:
    """会話応答の増分を生成要求に変換し、接続へ音声を返す。"""

    def __init__(
        self,
        voicevox_host: str,
        voicevox_port: int,
        voicevox_style_id: int,
        redis_host: str = "",
        redis_port: int = 0,
        s3_host: str = "",
        s3_port: int = 0,
        s3_access_key: str = "",
        s3_secret_key: str = "",
        *,
        cache_writer: VoiceCacheWriter | None,
        local_engine: LocalEngine | None = None,
        policy: CachePolicy = DEFAULT_CACHE_POLICY,
        analyzer_referrer: ServiceDiscoveryReferrer | None = None,
        analyzer_config: AnalyzerClientConfig | None = None,
    ) -> None:
        """接続ごとの音声キャッシュと話者スタイルを準備する。"""
        self.__vvox: VoiceCacheManager = VoiceCacheManager(
            voicevox_host=voicevox_host,
            voicevox_port=voicevox_port,
            redis_host=redis_host,
            redis_port=redis_port,
            s3_host=s3_host,
            s3_port=s3_port,
            s3_access_key=s3_access_key,
            s3_secret_key=s3_secret_key,
            cache_writer=cache_writer,
            policy=policy,
            local_engine=local_engine,
            analyzer_referrer=analyzer_referrer,
            analyzer_config=analyzer_config,
        )
        self.__voicevox_style_id: int = voicevox_style_id

    def close(self) -> None:
        """合成処理の終了後、接続が所有するキャッシュとHTTPプールを解放する。"""
        self.__vvox.close()

    async def communicate(
        self, ws: WebSocket, diagnostic: WebSocketDiagnostics | None = None
    ) -> None:
        """要求を順に復号して合成する。空データを含む復号失敗や切断はサービス入口へ伝える。"""
        diagnostic = diagnostic or WebSocketDiagnostics(
            logging.getLogger("sincro.VoiceSynthesizerWorker")
        )
        self._cancelled = CancelTargets()
        self._active: tuple[int, StreamContext] | None = None
        self._session_id: str | None = None
        self._pending: list[_PendingSynthesis] = []
        queue: asyncio.Queue[_PendingSynthesis] = asyncio.Queue(maxsize=16)
        tasks = (
            asyncio.create_task(self.__receive(ws, queue, diagnostic)),
            asyncio.create_task(self.__synthesize(ws, queue, diagnostic)),
        )
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            diagnostic.accept_failures = False
            cleanup = asyncio.gather(*tasks, return_exceptions=True)
            while not cleanup.done():
                try:
                    await asyncio.shield(cleanup)
                except asyncio.CancelledError:
                    continue

    async def __receive(
        self,
        ws: WebSocket,
        queue: asyncio.Queue[_PendingSynthesis],
        diagnostic: WebSocketDiagnostics,
    ) -> None:
        """合成中も取消制御を受信し、最大16件の未処理要求を保持する。"""
        while True:
            with diagnostic.operation("receive"):
                pack = await ws.receive_bytes()
            with diagnostic.operation("decode"):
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
                        result = pending.result
                        if self._cancelled.matches(
                            result.response_message.speech_id, result.attempt_id
                        ):
                            pending.cancelled = True
                    if self._active is not None:
                        speech_id, context = self._active
                        if not context.sent_final and self._cancelled.matches(
                            speech_id, context.attempt_id
                        ):
                            context.cancelled.set()
                    continue
                result = TextProcessorResult.from_msgpack(pack)
                if self._session_id is None:
                    self._session_id = result.session_id
                if result.session_id != self._session_id:
                    raise ValueError("Request session differs")
                if result.voice_text:
                    pending = _PendingSynthesis(
                        result,
                        self._cancelled.matches(
                            result.response_message.speech_id, result.attempt_id
                        ),
                    )
                    queue.put_nowait(pending)
                    self._pending.append(pending)

    async def __synthesize(
        self,
        ws: WebSocket,
        queue: asyncio.Queue[_PendingSynthesis],
        diagnostic: WebSocketDiagnostics,
    ) -> None:
        """受理順に合成し、取消済み要求も終端を一度返す。"""
        request_number = 0
        previous_speech_id: int | None = None
        while True:
            pending = await queue.get()
            self._pending.remove(pending)
            result = pending.result
            diagnostic.ids = {
                "session_id": result.session_id,
                "sequence_id": result.sequence_id,
                "attempt_id": result.attempt_id,
                "speech_id": result.response_message.speech_id,
            }
            if not result.voice_text:
                continue
            request = VoiceSynthesizerRequest(
                speech_id=result.response_message.speech_id,
                message=result.voice_text,
                audio_format="audio/wav",
                style_id=self.__voicevox_style_id,
                pre_phoneme_length=(
                    0.1
                    if result.response_message.speech_id != previous_speech_id
                    else 0.0
                ),
                post_phoneme_length=0.1,
            )
            # 接続内の各テキスト増分に番号を割り当て、同じ発話の別要求も区別する。
            request_number += 1
            fields = {
                "connection_id": diagnostic.connection_id,
                **diagnostic.ids,
                "request_number": request_number,
            }
            diagnostic.logger.info({"event": "synthesis_received", **fields})
            context = StreamContext(
                request_number, Event(), fields, attempt_id=result.attempt_id
            )
            self._active = (request.speech_id, context)
            if pending.cancelled or self._cancelled.matches(
                request.speech_id, result.attempt_id
            ):
                context.cancelled.set()
            try:
                await self._deliver(ws, request, context, diagnostic)
            finally:
                self._active = None
            # 実際に先頭区間を送った発話だけを前回発話として保持する（待機中スキップでは更新しない）。
            if context.ttfa_ms is not None:
                previous_speech_id = request.speech_id

    async def _deliver(
        self,
        ws: WebSocket,
        request: VoiceSynthesizerRequest,
        context: StreamContext,
        diagnostic: WebSocketDiagnostics,
    ) -> None:
        """要求の逐次配信を完了まで所有し、取得元と初回送信時間を終了結果に残す。"""
        fields = context.ids
        try:
            if context.cancelled.is_set():
                raise InterruptedError("Synthesis cancelled")
            iterator = self.__vvox.stream_voice(request, context)
            await deliver_stream(ws, iterator, context)
            diagnostic.logger.info({"event": "synthesis_generated", **fields})
        except InterruptedError:
            if not context.cancelled.is_set():
                raise
            terminal = VoiceSynthesizerChunk(
                request_id=context.request_id,
                speech_id=request.speech_id,
                attempt_id=context.attempt_id,
                sequence=context.sent_sequence,
                sample_offset=context.sent_samples,
                final=True,
                cancelled=True,
                pcm=b"",
                message="",
                mora_queue=[],
            )
            with diagnostic.operation("send"):
                async with asyncio.timeout(SEND_TIMEOUT_SECONDS):
                    await ws.send_bytes(terminal.to_msgpack())
            diagnostic.logger.info(
                {
                    "event": "synthesis_delivery",
                    **fields,
                    "operation": "send",
                    "cache": context.cache_source,
                    "ttfa_ms": context.ttfa_ms,
                    "outcome": "cancelled",
                }
            )
            return
        except (Exception, asyncio.CancelledError) as error:
            outcome = (
                "cancelled" if isinstance(error, asyncio.CancelledError) else "failed"
            )
            diagnostic.logger.log(
                logging.INFO if outcome == "cancelled" else logging.WARNING,
                {
                    "event": "synthesis_delivery",
                    **fields,
                    "operation": context.operation,
                    "cache": context.cache_source,
                    "ttfa_ms": context.ttfa_ms,
                    "outcome": outcome,
                    **failure_fields(error),
                },
            )
            # 逐次生成では読取りと送信が交互に進むため、失敗した境界を保持する。
            with diagnostic.operation(context.operation):
                raise
        # send_bytes完了だけを表す。RTCでの受信やブラウザー再生の完了ではない。
        diagnostic.logger.info(
            {
                "event": "synthesis_delivery",
                **fields,
                "operation": "send",
                "cache": context.cache_source,
                "ttfa_ms": context.ttfa_ms,
                "outcome": "success",
            }
        )
