"""受信と認識を同じ接続に所属させ、切断で未開始推論を取り消す。"""

import asyncio
from typing import TYPE_CHECKING

from fastapi import WebSocket
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import SpeechExtractorResult

from .recognition_input import RecognitionInput

if TYPE_CHECKING:
    from .recognizer_worker import RecognitionExecution

# Goの要求上限とExtractorの送信期限へ合わせる。超過は本文なしで接続異常を記録する。
MAX_REQUEST_BYTES = 1 << 20
SEND_TIMEOUT_SECONDS = 5


async def recognize_connection(
    ws: WebSocket,
    execution: RecognitionExecution,
    diagnostic: WebSocketDiagnostics,
) -> None:
    """受信を止めず、処理側だけが累積音声を所有する。どちらかの失敗で全タスクを回収する。"""
    # Goは未応答1件。受信は先読み1件までとし、過負荷を黙って破棄しない。
    incoming: asyncio.Queue[bytes] = asyncio.Queue(maxsize=1)
    async with asyncio.TaskGroup() as group:
        receiving = group.create_task(_receive(ws, incoming, diagnostic))
        group.create_task(_recognize(ws, incoming, execution, diagnostic))
        # 受信処理の終了は切断または失敗であり、子だけのCancelledErrorも接続全体へ伝える。
        await receiving


async def _receive(
    ws: WebSocket,
    incoming: asyncio.Queue[bytes],
    diagnostic: WebSocketDiagnostics,
) -> None:
    """推論待ち中も切断を検出する。空フレームは不正な要求として受信時に拒否する。"""
    while True:
        with diagnostic.operation("receive"):
            pack = await ws.receive_bytes()
        with diagnostic.operation("decode"):
            if len(pack) > MAX_REQUEST_BYTES:
                raise ValueError("Recognition request exceeds 1 MiB.")
            if not pack:
                raise ValueError("Empty recognition request.")
            incoming.put_nowait(pack)
        await asyncio.sleep(0)


async def _recognize(
    ws: WebSocket,
    incoming: asyncio.Queue[bytes],
    execution: RecognitionExecution,
    diagnostic: WebSocketDiagnostics,
) -> None:
    """一要求ずつ認識・保存受渡し・送信する。取消時も実行器の回収後に音声を解放する。"""
    audio = RecognitionInput()
    session = execution.new_session()
    try:
        while True:
            pack = await incoming.get()
            with diagnostic.operation("decode"):
                request = SpeechExtractorResult.from_msgpack(pack)
            del pack
            diagnostic.ids = {
                "session_id": request.session_id,
                "speech_id": request.speech_id,
                "sequence_id": request.sequence_id,
            }
            try:
                with diagnostic.operation("process"):
                    audio.append(request)
                    result = await execution.recognize(
                        spe_result=request, session=session
                    )
                with diagnostic.operation("send"):
                    async with asyncio.timeout(SEND_TIMEOUT_SECONDS):
                        await ws.send_bytes(result.to_msgpack())
            finally:
                audio.release_confirmed()
                del request
    finally:
        # 実行器が開始済み推論を回収してから、例外の保持期間と無関係にPCMを解放する。
        session.close()
        del session, audio
