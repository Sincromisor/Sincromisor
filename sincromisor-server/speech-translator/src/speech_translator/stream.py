"""翻訳 WebSocket の入力遅延管理・フレーム検証・双方向ストリーム・イベント送出。"""

import asyncio
import logging

from anyio import CancelScope
from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from sincro_models import (
    SpeechTranslatorControlRequest,
    SpeechTranslatorEvent,
    SpeechTranslatorInitializeRequest,
)
from sincro_models.speech_translator import (
    MessagePackDecodeError,
    TranslatorErrorCode,
    TranslatorEventType,
)

from .engine import EngineOutput
from .worker import SessionWorker

LOGGER = logging.getLogger("sincro.SpeechTranslator")

# 16kHz モノラル s16le の 0.1 秒分と、遅延判定用の毎秒バイト数。
STEP_BYTES = 3200
BYTES_PER_SECOND = 32000
LATE_ENTER_SECONDS = 5.0
LATE_EXIT_SECONDS = 2.0

INITIALIZE_LIMIT = 512 * 1024
PCM_LIMIT = 64 * 1024
CONTROL_LIMIT = 1024
# 下り audio イベント 1 件の契約上限（256 KiB）。大きい出力は偶数バイト境界で分割する。
AUDIO_EVENT_LIMIT = 256 * 1024
OUTPUT_AUDIO_SAMPLING_RATE = 24000


class RequestError(Exception):
    """外部へ返せる固定エラーコードを保持する。"""

    def __init__(self, code: TranslatorErrorCode) -> None:
        self.code = code


class InputBuffer:
    """受信済み未処理 PCM の長さと遅延状態をイベントループ上で管理する。"""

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


class EventSender:
    """接続内の通番と全イベントの送信順を一元管理する。"""

    def __init__(self, websocket: WebSocket) -> None:
        self.websocket = websocket
        self.sequence = 0
        self._lock = asyncio.Lock()

    async def _send_event(self, event: SpeechTranslatorEvent) -> None:
        await self.websocket.send_bytes(event.to_msgpack())
        self.sequence = event.sequence

    def _next_event(
        self,
        event_type: TranslatorEventType,
        *,
        text: str | None = None,
        audio_pcm: bytes | None = None,
        late: bool | None = None,
        error_code: TranslatorErrorCode | None = None,
    ) -> SpeechTranslatorEvent:
        return SpeechTranslatorEvent(
            event_type=event_type,
            sequence=self.sequence + 1,
            text=text,
            audio_pcm=audio_pcm,
            audio_sampling_rate=(
                OUTPUT_AUDIO_SAMPLING_RATE if audio_pcm is not None else None
            ),
            late=late,
            error_code=error_code,
        )

    async def send_ready(self) -> None:
        """推論準備完了イベントを送出する。"""
        async with self._lock:
            await self._send_event(self._next_event("ready"))

    async def send_done(self) -> None:
        """翻訳完了イベントを送出する。"""
        async with self._lock:
            await self._send_event(self._next_event("done"))

    async def send_late(self, late: bool) -> None:
        """入力遅延状態の遷移イベントを送出する。"""
        async with self._lock:
            await self._send_event(self._next_event("late", late=late))

    async def send_error(self, error_code: TranslatorErrorCode) -> None:
        """固定エラーコード付きエラーイベントを送出する。"""
        async with self._lock:
            await self._send_event(self._next_event("error", error_code=error_code))

    async def output(self, output: EngineOutput) -> None:
        """同じ句の訳文と音声の間に遅延イベントが割り込まないよう送信する。"""
        async with self._lock:
            if output.text:
                await self._send_event(self._next_event("text", text=output.text))
            if output.audio_pcm:
                for offset in range(0, len(output.audio_pcm), AUDIO_EVENT_LIMIT):
                    chunk = output.audio_pcm[offset : offset + AUDIO_EVENT_LIMIT]
                    await self._send_event(self._next_event("audio", audio_pcm=chunk))


async def receive_initialize(websocket: WebSocket) -> SpeechTranslatorInitializeRequest:
    """初回バイナリフレームを受信・検証し初期化要求モデルを返す。"""
    frame = await websocket.receive()
    if frame["type"] == "websocket.disconnect":
        raise WebSocketDisconnect
    packed = frame.get("bytes")
    if not isinstance(packed, bytes) or len(packed) > INITIALIZE_LIMIT:
        raise RequestError("protocol_error")
    try:
        return SpeechTranslatorInitializeRequest.from_msgpack(packed)
    except MessagePackDecodeError:
        raise RequestError("protocol_error") from None
    except ValidationError, ValueError:
        raise RequestError("invalid_request") from None


class Stream:
    """受信と推論を独立に進め、切断時は推論待機を中断して所有者へ解放を委ねる。"""

    def __init__(self, sender: EventSender, session_id: str) -> None:
        self.sender = sender
        self.session_id = session_id
        self.received_bytes = 0
        self.buffer = InputBuffer()
        self.queue: asyncio.Queue[bytes | None] = asyncio.Queue()

    async def _late(self) -> None:
        late = self.buffer.update_late()
        if late is not None:
            LOGGER.info(
                {
                    "event": "translator_late",
                    "session_id": self.session_id,
                    "late": late,
                }
            )
            await self.sender.send_late(late)

    async def receive(self) -> None:
        """話し終え以降の入力は無視し、切断を検知するまで受信を続ける。"""
        finishing = False
        while True:
            frame = await self.sender.websocket.receive()
            if frame["type"] == "websocket.disconnect":
                raise WebSocketDisconnect
            if finishing:
                continue
            pcm = frame.get("bytes")
            if isinstance(pcm, bytes):
                if not pcm or len(pcm) % 2 or len(pcm) > PCM_LIMIT:
                    raise RequestError("protocol_error")
                self.received_bytes += len(pcm)
                self.buffer.pending_bytes += len(pcm)
                self.queue.put_nowait(pcm)
                await self._late()
                continue
            control = frame.get("text")
            if (
                not isinstance(control, str)
                or len(control.encode("utf-8")) > CONTROL_LIMIT
            ):
                raise RequestError("protocol_error")
            try:
                SpeechTranslatorControlRequest.model_validate_json(control)
            except ValidationError:
                raise RequestError("invalid_request") from None
            finishing = True
            self.queue.put_nowait(None)

    async def _step(self, worker: SessionWorker, pcm: bytes) -> None:
        output = await worker.process(pcm)
        self.buffer.pending_bytes -= len(pcm)
        await self.sender.output(output)
        await self._late()

    async def process(self, worker: SessionWorker) -> None:
        """0.1 秒区間を処理し、finish で端数と残余出力を確定する。"""
        pending = bytearray()
        while True:
            pcm = await self.queue.get()
            if pcm is None:
                if pending:
                    await self._step(worker, bytes(pending))
                await self.sender.output(await worker.process(None))
                return
            pending.extend(pcm)
            while len(pending) >= STEP_BYTES:
                chunk = bytes(pending[:STEP_BYTES])
                del pending[:STEP_BYTES]
                await self._step(worker, chunk)

    async def run(self, worker: SessionWorker) -> None:
        """受信切断または推論完了の早い方で両タスクを終了する。"""
        receiver = asyncio.create_task(self.receive())
        processor = asyncio.create_task(self.process(worker))
        tasks = (receiver, processor)
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            # 切断と完了が同時なら切断を優先し、閉じた接続への送信を防ぐ。
            for task in tasks:
                if task in done:
                    task.result()
        finally:
            for task in tasks:
                task.cancel()
            with CancelScope(shield=True):
                await asyncio.gather(*tasks, return_exceptions=True)
