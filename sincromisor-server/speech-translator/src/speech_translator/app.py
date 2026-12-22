"""翻訳サービスの HTTP 制御 API と WebSocket エンドポイントを公開する。"""

import logging
import time
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from sincro_models import SpeechTranslatorInitializeRequest
from sincro_models.speech_translator import TranslatorErrorCode

from .engine import TranslationEngine
from .models.process_argument import EngineName
from .stream import (
    BYTES_PER_SECOND,
    EventSender,
    RequestError,
    Stream,
    receive_initialize,
)
from .worker import TranslatorBusyError, TranslatorWorker

LOGGER = logging.getLogger("sincro.SpeechTranslator")


async def _handle_translate_websocket(
    websocket: WebSocket, worker: TranslatorWorker
) -> None:
    """単一翻訳 WebSocket 接続の初期化・ストリーム実行・固定エラー応答を行う。"""
    await websocket.accept()
    sender = EventSender(websocket)
    error_code: TranslatorErrorCode | None = None
    request: SpeechTranslatorInitializeRequest | None = None
    stream: Stream | None = None
    started_at = time.monotonic()
    try:
        request = await receive_initialize(websocket)
        LOGGER.info(
            {
                "event": "translator_start",
                "session_id": request.session_id,
                "direction": request.direction,
                "voice_reference": (
                    "fixed" if request.voice_sample is not None else "self"
                ),
            }
        )
        async with worker.session(request) as session:
            await sender.send_ready()
            stream = Stream(sender, request.session_id)
            await stream.run(session)
        await sender.send_done()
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
                "input_seconds": (
                    stream.received_bytes / BYTES_PER_SECOND
                    if stream is not None
                    else 0
                ),
                "elapsed_seconds": time.monotonic() - started_at,
                "error_code": error_code,
            }
        )
    if error_code is not None:
        try:
            await sender.send_error(error_code)
            await websocket.close(
                code=1013 if error_code == "translator_busy" else 1008
            )
        except WebSocketDisconnect:
            pass


def create_app(
    engine: TranslationEngine,
    engine_name: EngineName = "fake",
    busy_timeout: float = 3.0,
    *,
    idle_offload_seconds: float = 0.0,
) -> FastAPI:
    """準備済みエンジンの死活確認・保守制御 API と翻訳 WebSocket を公開する。"""
    worker = TranslatorWorker(
        engine, busy_timeout, idle_offload_seconds=idle_offload_seconds
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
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
        """退避中エンジンの先読み復帰を非同期予約する。稼働中・保守中は busy を返す。"""
        return {
            "worker_type": "SpeechTranslator",
            "action": "prewarm",
            "status": worker.schedule_prewarm(),
        }

    @app.post("/api/v1/SpeechTranslator/offload")
    async def offload() -> dict[str, str]:
        """非稼働時だけ即時 CPU 退避を非同期予約する。退避無効時は noop、稼働中は busy を返す。"""
        return {
            "worker_type": "SpeechTranslator",
            "action": "offload",
            "status": worker.schedule_offload(),
        }

    @app.websocket("/api/v1/SpeechTranslator/translate")
    async def translate(websocket: WebSocket) -> None:
        await _handle_translate_websocket(websocket, worker)

    return app
