"""実WebSocket受信処理へ固定MessagePackを渡し、累積音声の有効範囲と所有を確認する。"""

import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from starlette.routing import WebSocketRoute
from starlette.websockets import WebSocketDisconnect, WebSocketState


@pytest.mark.parametrize("coalesced", [False, True])
def test_receive_buffer_capacity_and_speech_ids(monkeypatch, coalesced):
    requests = [
        SpeechExtractorResult(
            session_id="a",
            speech_id=speech,
            sequence_id=index,
            confirmed=confirmed,
            start_at=0,
            voice=np.arange(size, dtype=np.int16),
        )
        for index, (speech, size, confirmed) in enumerate(
            [(1, 4, False), (1, 1, False), (1, 1, False), (1, 10, True), (2, 3, True)],
            1,
        )
    ]
    if coalesced:
        # 送信中の最初の差分を除き、同じ発話の未送信分だけを末尾通番で代表する。
        combined = requests[3].model_copy(deep=True)
        combined.voice = np.concatenate([request.voice for request in requests[1:4]])
        requests = [requests[0], combined, requests[4]]
    received, sent, backing = [], [], []

    class Execution:
        def close(self):
            pass

        def new_session(self):
            return self

        async def recognize(self, spe_result, session):
            voice = spe_result.voice
            assert voice.flags.writeable
            assert voice.flags.c_contiguous
            assert voice.dtype == np.int16
            received.append(voice.copy())
            backing.append(voice.base)
            await asyncio.sleep(0)
            np.testing.assert_array_equal(voice, received[-1])
            return SpeechRecognizerResult(
                session_id=spe_result.session_id,
                speech_id=spe_result.speech_id,
                sequence_id=spe_result.sequence_id,
                start_at=spe_result.start_at,
                confirmed=spe_result.confirmed,
                result=[("認識", 1.0)],
            )

    class Socket:
        client_state = WebSocketState.CONNECTED
        application_state = WebSocketState.CONNECTED

        def __init__(self):
            self.packs = [request.to_msgpack() for request in requests]
            self.replies = asyncio.Queue()
            self.first = True

        async def accept(self):
            pass

        async def receive_bytes(self):
            if not self.first:
                await self.replies.get()
            self.first = False
            if not self.packs:
                raise WebSocketDisconnect(1000)
            return self.packs.pop(0)

        async def send_bytes(self, pack):
            sent.append(SpeechRecognizerResult.from_msgpack(pack))
            self.replies.put_nowait(None)

        async def close(self):
            pass

    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    from SpeechRecognizerNemoProcess import SpeechRecognizerNemoProcess

    app = SpeechRecognizerNemoProcess(Mock()).create_app(
        Mock(recognize=Execution().recognize)
    )
    route = next(
        route
        for route in app.routes
        if isinstance(route, WebSocketRoute) and route.path.endswith("/recognize")
    )
    asyncio.run(route.endpoint(Socket()))
    expected = np.empty(0, dtype=np.int16)
    previous_speech = -1
    for request, voice, response in zip(requests, received, sent, strict=True):
        expected = (
            request.voice.copy()
            if request.speech_id != previous_speech
            else np.append(expected, request.voice)
        )
        previous_speech = request.speech_id
        np.testing.assert_array_equal(voice, expected)
        assert (response.speech_id, response.sequence_id, response.confirmed) == (
            request.speech_id,
            request.sequence_id,
            request.confirmed,
        )
    if not coalesced:
        assert backing[1] is backing[2]
        assert backing[2] is not backing[3]
        assert backing[3] is not backing[4]


@pytest.mark.parametrize("initialization_fails", [False, True])
def test_recognizer_start_and_cleanup(monkeypatch, initialization_fails):
    import sincro_recognizer.recognition_storage as storage_module
    import sincro_recognizer.recognizer_execution as execution_module

    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    import SpeechRecognizerNemoProcess as entry

    events = []
    settings = Mock()
    settings.idle_offload_seconds = 0
    monkeypatch.setattr(entry, "ServiceDiscoveryReporter", Mock())
    monkeypatch.setattr(entry, "ServiceDiscoveryReferrer", Mock())
    monkeypatch.setattr(
        storage_module,
        "RecognitionStorage",
        lambda _: SimpleNamespace(close=lambda: events.append("storage_close")),
    )

    def create_execution(*_args, **_kwargs):
        if initialization_fails:
            raise RuntimeError("model initialization")
        return SimpleNamespace(close=lambda: events.append("recognizer_close"))

    monkeypatch.setattr(execution_module, "RecognizerExecution", create_execution)

    def serve(app, **kwargs):
        assert kwargs["ws_max_size"] == 1 << 20
        assert any(route.path.endswith("/recognize") for route in app.routes)
        events.append("serve")

    monkeypatch.setattr(entry.uvicorn, "run", serve)
    process = entry.SpeechRecognizerNemoProcess(settings)
    if initialization_fails:
        with pytest.raises(RuntimeError, match="model initialization"):
            process.start()
        assert events == ["storage_close"]
    else:
        process.start()
        assert events == ["serve", "recognizer_close", "storage_close"]
