"""認識サービスのHTTP状態確認と接続の生存期間を所有する。"""

import asyncio
import logging

from fastapi import FastAPI, WebSocket
from fastapi.responses import JSONResponse
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from starlette.websockets import WebSocketState

from .recognition_connection import recognize_connection
from .recognizer_worker import RecognitionExecution


def create_recognizer_app(execution: RecognitionExecution, worker_type: str) -> FastAPI:
    """ロード済み実行器だけを公開する。モデル・保存の終了は起動側が所有する。"""
    sessions = 0
    logger = logging.getLogger(f"sincro.{worker_type}")
    app = FastAPI()

    @app.get(f"/api/v1/{worker_type}/statuses")
    async def get_status() -> JSONResponse:
        """監視へ処理種別と現在の接続数だけを返す。"""
        return JSONResponse({"worker_type": worker_type, "sessions": sessions})

    @app.post(f"/api/v1/{worker_type}/prewarm")
    async def prewarm() -> JSONResponse:
        """退避中GPUモデルの非同期先読み復帰を予約する。非対応サービスではnoopを返す。"""
        schedule_prewarm = getattr(execution, "schedule_prewarm", None)
        if not callable(schedule_prewarm):
            status = "noop"
        else:
            status = "accepted" if bool(schedule_prewarm()) else "noop"
        return JSONResponse(
            {"worker_type": worker_type, "action": "prewarm", "status": status}
        )

    @app.post(f"/api/v1/{worker_type}/offload")
    async def offload() -> JSONResponse:
        """接続数0かつ非稼働時だけ即時CPU退避を予約する。使用中は中断せずbusyを返す。"""
        if sessions > 0:
            return JSONResponse(
                {"worker_type": worker_type, "action": "offload", "status": "busy"}
            )
        schedule_offload = getattr(execution, "schedule_idle_offload_now", None)
        if not callable(schedule_offload):
            status = "noop"
        else:
            status = str(schedule_offload())
        return JSONResponse(
            {"worker_type": worker_type, "action": "offload", "status": status}
        )

    @app.websocket("/api/v1/SpeechRecognizer/recognize")
    async def websocket_chat_endpoint(ws: WebSocket) -> None:
        """接続単位の診断と後始末を所有し、要求処理の主原因を保持する。"""
        # 本文を持つ要求の処理はワーカーへ委ね、ここでは接続の生存期間を管理する。
        nonlocal sessions
        diagnostic = WebSocketDiagnostics(logger)
        diagnostic.start()
        sessions += 1
        # 直前にPOST /offloadで投入された未開始の退避ジョブがあれば、接続開始時点で無効化する。
        cancel_offload = getattr(execution, "cancel_pending_offload", None)
        if callable(cancel_offload):
            cancel_offload()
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
