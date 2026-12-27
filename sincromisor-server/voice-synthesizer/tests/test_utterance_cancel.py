"""合成中と待機中の取消で終端順序と次要求を検証する。"""

import asyncio
from importlib import import_module
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

from sincro_models import (
    PipelineCancelControl,
    TextProcessorResult,
    VoiceSynthesizerChunk,
)
from starlette.websockets import WebSocketDisconnect
from test_blocking_work import request_pack
from voice_synthesizer.VoiceSynthesizer import VoiceSynthesizerWorker


def test_cancel_stream_and_pending_request(monkeypatch):
    async def run():
        incoming = asyncio.Queue()
        outgoing = asyncio.Queue()
        calls = []
        released = Event()
        cancelled = Event()

        def stream(request, context):
            calls.append((request.speech_id, request.pre_phoneme_length))
            fields = {
                "request_id": context.request_id,
                "speech_id": request.speech_id,
                "attempt_id": context.attempt_id,
            }
            yield VoiceSynthesizerChunk(
                **fields,
                sequence=0,
                sample_offset=0,
                final=False,
                cancelled=False,
                pcm=b"\1\0",
                message="音声",
                mora_queue=[],
            )
            if request.speech_id == 8:
                assert context.cancelled.wait(3)
                cancelled.set()
                assert released.wait(3)
                raise InterruptedError("cancelled")
            yield VoiceSynthesizerChunk(
                **fields,
                sequence=1,
                sample_offset=1,
                final=True,
                cancelled=False,
                pcm=b"",
                message="",
                mora_queue=[],
            )

        module = import_module(
            "voice_synthesizer.VoiceSynthesizer.VoiceSynthesizerWorker"
        )
        monkeypatch.setattr(
            module,
            "VoiceCacheManager",
            Mock(return_value=SimpleNamespace(stream_voice=stream, close=Mock())),
        )
        worker = VoiceSynthesizerWorker(
            "unused",
            1,
            3,
            "unused",
            1,
            "unused",
            1,
            "fixture",
            "fixture",
            cache_writer=Mock(),
        )

        async def receive():
            pack = await incoming.get()
            if pack is None:
                raise WebSocketDisconnect(1000)
            return pack

        async def send(pack):
            outgoing.put_nowait(VoiceSynthesizerChunk.from_msgpack(pack))

        def request(speech, attempt):
            result = TextProcessorResult.from_msgpack(request_pack())
            result.response_message.speech_id = speech
            result.attempt_id = attempt
            return result.to_msgpack()

        def cancel(speech, attempt):
            return PipelineCancelControl(
                control="cancel",
                session_id="fixture",
                speech_id=speech,
                attempt_id=attempt,
                reason="barge_in",
            ).to_msgpack()

        task = asyncio.create_task(
            worker.communicate(SimpleNamespace(receive_bytes=receive, send_bytes=send))
        )
        try:
            async with asyncio.timeout(5):
                incoming.put_nowait(request(8, 1))
                first = await outgoing.get()
                assert not first.final
                incoming.put_nowait(request(9, 2))
                incoming.put_nowait(cancel(9, 2))
                incoming.put_nowait(cancel(8, 1))
                for speech in range(100, 165):
                    incoming.put_nowait(cancel(speech, 1))
                incoming.put_nowait(request(9, 3))
                assert await asyncio.to_thread(cancelled.wait, 3)
                released.set()
                endings = [await outgoing.get() for _ in range(4)]
                assert [
                    (c.request_id, c.sequence, c.sample_offset, c.cancelled, c.final)
                    for c in endings
                ] == [
                    (1, 1, 1, True, True),
                    (2, 0, 0, True, True),
                    (3, 0, 0, False, False),
                    (3, 1, 1, False, True),
                ]
                assert calls == [(8, 0.1), (9, 0.1)]
        finally:
            released.set()
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            worker.close()

    asyncio.run(run())
