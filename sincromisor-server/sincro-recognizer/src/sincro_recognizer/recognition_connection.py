"""受信と認識を同じ接続に所属させ、切断で未開始推論を取り消す。"""

import asyncio
import logging
from typing import TYPE_CHECKING

from fastapi import WebSocket
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import SpeechExtractorResult

from .recognition_input import RecognitionInput

if TYPE_CHECKING:
    from .recognizer_worker import RecognitionExecution, RecognitionSession

# Goの要求上限とExtractorの送信期限へ合わせる。超過は本文なしで接続異常を記録する。
MAX_REQUEST_BYTES = 1 << 20
SEND_TIMEOUT_SECONDS = 5
# throttled モードで最後の未確定パケットから追加入力が途絶えた休止を検知し、
# 確定到着前に1回だけ先行認識を走らせるまでの待機秒数。
PRE_CONFIRM_IDLE_DELAY_SECONDS = 0.2

LOGGER = logging.getLogger("sincro.RecognitionConnection")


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


async def _cancel_preconfirm(task: asyncio.Task[bool] | None) -> None:
    """先行認識タスクを取り消し、重複キャンセルに耐えながら開始済み推論の回収を完了する。"""
    if task is None:
        return
    if not task.done():
        task.cancel()
    cleanup = asyncio.gather(task, return_exceptions=True)
    while not cleanup.done():
        try:
            await asyncio.shield(cleanup)
        except asyncio.CancelledError:
            # 終了要求が重なっても回収を中断せず、開始済み推論の完了と後続の解放を保証する。
            continue


async def _wait_preconfirm_for_confirmation(task: asyncio.Task[bool] | None) -> None:
    """確定要求の直前に走っていた先行認識を合流し、失敗時は通常確定へ縮退する。"""
    if task is None:
        return
    try:
        await task
    except asyncio.CancelledError:
        raise
    except (
        Exception
    ):  # reason: 先行認識の失敗で確定認識の本処理を中断せず通常経路へ縮退する。
        LOGGER.warning("Pre-confirmation recognition failed.", exc_info=True)


async def _wait_next_packet(
    incoming: asyncio.Queue[bytes],
    audio: RecognitionInput,
    session: RecognitionSession,
    execution: RecognitionExecution,
) -> tuple[bytes, asyncio.Task[bool] | None]:
    """次パケットを待つ。休止入りかつ空きGPU時だけ未確定末尾を1回先行認識する。"""
    needs_preconfirm = getattr(session, "needs_preconfirm", None)
    can_schedule = getattr(execution, "can_schedule_preconfirm", None)
    preconfirm = getattr(execution, "preconfirm", None)
    if (
        audio.confirmed
        or not callable(needs_preconfirm)
        or not callable(can_schedule)
        or not callable(preconfirm)
        or not needs_preconfirm(audio.speech_id, audio.used)
    ):
        return await incoming.get(), None
    try:
        return await asyncio.wait_for(
            incoming.get(), timeout=PRE_CONFIRM_IDLE_DELAY_SECONDS
        ), None
    except TimeoutError:
        pass
    preconfirm_task: asyncio.Task[bool] | None = None
    if can_schedule():
        snapshot = audio.snapshot_request()
        if snapshot is not None:
            preconfirm_task = asyncio.create_task(preconfirm(session, snapshot))
    try:
        pack = await incoming.get()
    except BaseException:
        await _cancel_preconfirm(preconfirm_task)
        raise
    return pack, preconfirm_task


async def _recognize(
    ws: WebSocket,
    incoming: asyncio.Queue[bytes],
    execution: RecognitionExecution,
    diagnostic: WebSocketDiagnostics,
) -> None:
    """一要求ずつ認識・保存受渡し・送信する。取消時も実行器の回収後に音声を解放する。"""
    audio = RecognitionInput()
    session = execution.new_session()
    preconfirm_task: asyncio.Task[bool] | None = None
    try:
        while True:
            pack, preconfirm_task = await _wait_next_packet(
                incoming, audio, session, execution
            )
            with diagnostic.operation("decode"):
                request = SpeechExtractorResult.from_msgpack(pack)
            del pack
            diagnostic.ids = {
                "session_id": request.session_id,
                "speech_id": request.speech_id,
                "sequence_id": request.sequence_id,
            }
            try:
                if request.confirmed:
                    await _wait_preconfirm_for_confirmation(preconfirm_task)
                else:
                    await _cancel_preconfirm(preconfirm_task)
                preconfirm_task = None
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
        await _cancel_preconfirm(preconfirm_task)
        session.close()
        del session, audio
