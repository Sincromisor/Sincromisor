"""翻訳WebSocketのフレーム検証・受信キュー・イベント送信を調停する。"""

import asyncio
import logging
import time
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from anyio import CancelScope
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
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

from .engine import EngineOutput, TranslationEngine
from .models.process_argument import EngineName
from .worker import (
    BYTES_PER_SECOND,
    STEP_BYTES,
    InputBuffer,
    SessionWorker,
    TranslatorBusyError,
    TranslatorWorker,
)

LOGGER = logging.getLogger("sincro.SpeechTranslator")
INITIALIZE_LIMIT = 512 * 1024
PCM_LIMIT = 64 * 1024
CONTROL_LIMIT = 1024
# 下りaudioイベント1件の契約上限（256 KiB）。大きい出力は偶数バイト境界で分割する。
AUDIO_EVENT_LIMIT = 256 * 1024


class RequestError(Exception):
    """外部へ返せる固定エラーコードを保持する。"""

    def __init__(self, code: TranslatorErrorCode) -> None:
        self.code = code


class EventSender:
    """接続内の通番と全イベントの送信順を一元管理する。"""

    def __init__(self, websocket: WebSocket) -> None:
        self.websocket = websocket
        self.sequence = 0
        self._lock = asyncio.Lock()

    async def send(
        self,
        event_type: TranslatorEventType,
        *,
        text: str | None = None,
        audio_pcm: bytes | None = None,
        late: bool | None = None,
        error_code: TranslatorErrorCode | None = None,
    ) -> None:
        """固定スキーマを検証し、単調増加する通番で送出する。"""
        async with self._lock:
            await self._send(
                event_type,
                text=text,
                audio_pcm=audio_pcm,
                late=late,
                error_code=error_code,
            )

    async def _send(
        self,
        event_type: TranslatorEventType,
        *,
        text: str | None = None,
        audio_pcm: bytes | None = None,
        late: bool | None = None,
        error_code: TranslatorErrorCode | None = None,
    ) -> None:
        event = SpeechTranslatorEvent(
            event_type=event_type,
            sequence=self.sequence + 1,
            text=text,
            audio_pcm=audio_pcm,
            audio_sampling_rate=24000 if audio_pcm is not None else None,
            late=late,
            error_code=error_code,
        )
        await self.websocket.send_bytes(event.to_msgpack())
        self.sequence = event.sequence

    async def output(self, output: EngineOutput) -> None:
        """同じ句の訳文と音声の間に遅延イベントが割り込まないよう送信する。"""
        async with self._lock:
            if output.text:
                await self._send("text", text=output.text)
            if output.audio_pcm:
                for offset in range(0, len(output.audio_pcm), AUDIO_EVENT_LIMIT):
                    await self._send(
                        "audio",
                        audio_pcm=output.audio_pcm[offset : offset + AUDIO_EVENT_LIMIT],
                    )


async def _initialize(websocket: WebSocket) -> SpeechTranslatorInitializeRequest:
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
            await self.sender.send("late", late=late)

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
        """0.1秒区間を処理し、finishで端数と残余出力を確定する。"""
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


def create_app(
    engine: TranslationEngine,
    engine_name: EngineName = "fake",
    busy_timeout: float = 3.0,
    *,
    idle_offload_seconds: float = 0.0,
) -> FastAPI:
    """準備済みエンジンの死活確認と翻訳WebSocketを公開する。"""
    worker = TranslatorWorker(
        engine, busy_timeout, idle_offload_seconds=idle_offload_seconds
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        worker.start()
        try:
            yield
        finally:
            await worker.aclose()

    app = FastAPI(lifespan=lifespan)

    @app.get("/api/v1/SpeechTranslator/statuses")
    async def statuses() -> dict[str, str | bool]:
        return {
            "worker_type": "SpeechTranslator",
            "ready": True,
            "engine": engine_name,
            "busy": worker.busy,
        }

    @app.post("/api/v1/SpeechTranslator/prewarm")
    async def prewarm() -> dict[str, str]:
        """退避中エンジンの先読み復帰を非同期予約する。稼働中・保守中はbusyを返す。"""
        return {
            "worker_type": "SpeechTranslator",
            "action": "prewarm",
            "status": worker.schedule_prewarm(),
        }

    @app.post("/api/v1/SpeechTranslator/offload")
    async def offload() -> dict[str, str]:
        """非稼働時だけ即時CPU退避を非同期予約する。退避無効時はnoop、稼働中はbusyを返す。"""
        return {
            "worker_type": "SpeechTranslator",
            "action": "offload",
            "status": worker.schedule_offload(),
        }

    @app.websocket("/api/v1/SpeechTranslator/translate")
    async def translate(websocket: WebSocket) -> None:
        await websocket.accept()
        sender = EventSender(websocket)
        error_code: TranslatorErrorCode | None = None
        request: SpeechTranslatorInitializeRequest | None = None
        stream: Stream | None = None
        started_at = time.monotonic()
        try:
            request = await _initialize(websocket)
            LOGGER.info(
                {
                    "event": "translator_start",
                    "session_id": request.session_id,
                    "direction": request.direction,
                    "voice_reference": "fixed"
                    if request.voice_sample is not None
                    else "self",
                }
            )
            async with worker.session(request) as session:
                await sender.send("ready")
                stream = Stream(sender, request.session_id)
                await stream.run(session)
            await sender.send("done")
            await websocket.close()
        except WebSocketDisconnect:
            return
        except RequestError as error:
            error_code = error.code
        except TranslatorBusyError:
            error_code = "translator_busy"
        except Exception:  # noqa: BLE001  # reason: 推論境界の例外を固定コードへ変換する。
            # 推論例外や検証例外の本文には音声・訳文が含まれ得る。
            error_code = "engine_error"
        finally:
            LOGGER.info(
                {
                    "event": "translator_end",
                    "session_id": request.session_id if request is not None else None,
                    "direction": request.direction if request is not None else None,
                    "input_seconds": stream.received_bytes / BYTES_PER_SECOND
                    if stream is not None
                    else 0,
                    "elapsed_seconds": time.monotonic() - started_at,
                    "error_code": error_code,
                }
            )
        if error_code is not None:
            try:
                await sender.send("error", error_code=error_code)
                await websocket.close(
                    code=1013 if error_code == "translator_busy" else 1008
                )
            except WebSocketDisconnect:
                pass

    return app
