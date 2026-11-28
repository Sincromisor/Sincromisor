"""認識サービスのHTTP状態確認と接続の生存期間を所有する。"""

import asyncio
import logging

from fastapi import FastAPI, WebSocket
from fastapi.responses import JSONResponse
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from starlette.websockets import WebSocketState

from .recognition_connection import recognize_connection
from .recognizer_execution import RecognizerExecution


def create_recognizer_app(execution: RecognizerExecution, worker_type: str) -> FastAPI:
    """ロード済み実行器だけを公開する。モデル・保存の終了は起動側が所有する。"""
    sessions = 0
    logger = logging.getLogger(f"sincro.{worker_type}")
    app = FastAPI()

    @app.get(f"/api/v1/{worker_type}/statuses")
    async def get_status() -> JSONResponse:
        """監視へ処理種別と現在の接続数だけを返す。"""
        return JSONResponse({"worker_type": worker_type, "sessions": sessions})

    @app.websocket("/api/v1/SpeechRecognizer/recognize")
    async def websocket_chat_endpoint(ws: WebSocket) -> None:
        """接続単位の診断と後始末を所有し、要求処理の主原因を保持する。"""
        # 本文を持つ要求の処理はワーカーへ委ね、ここでは接続の生存期間を管理する。
        nonlocal sessions
        diagnostic = WebSocketDiagnostics(logger)
        diagnostic.start()
        sessions += 1
        try:
            with diagnostic.operation("accept"):
                await ws.accept()
            await recognize_connection(ws, execution, diagnostic)
        except asyncio.CancelledError as error:
            diagnostic.finish(error)
            raise
        except Exception as error:  # noqa: BLE001  # reason: 接続境界で安全な原因を記録し、他接続へ例外を波及させない。
            diagnostic.finish(error)
        else:
            diagnostic.finish()
        finally:
            sessions -= 1
            # 切断済みの接続は再度closeせず、後始末の失敗も主原因と別に記録する。
            if (
                ws.client_state != WebSocketState.DISCONNECTED
                and ws.application_state != WebSocketState.DISCONNECTED
            ):
                try:
                    await ws.close()
                except Exception as error:  # noqa: BLE001  # reason: 接続境界で安全な原因を記録し、他接続へ例外を波及させない。
                    diagnostic.cleanup_failed(error)

    return app
