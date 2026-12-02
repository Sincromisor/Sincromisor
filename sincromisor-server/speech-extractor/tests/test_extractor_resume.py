"""初期化要求が実際の抽出処理へ引き継がれることを確認する。"""

import asyncio
from pathlib import Path
from types import SimpleNamespace

import test_chunk_buffer as harness
from sincro_models import SpeechExtractorInitializeRequest
from speech_extractor.SpeechExtractor import SpeechExtractorWorker
from starlette.websockets import WebSocketState

models = harness.models


def test_endpoint_reconnect_uses_initialization_numbers(models, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    from SpeechExtractorProcess import SpeechExtractorProcess

    class EndpointSocket(harness.Socket):
        client_state = WebSocketState.CONNECTED
        application_state = WebSocketState.CONNECTED

        async def accept(self):
            pass

        async def close(self):
            self.application_state = WebSocketState.DISCONNECTED

    async def run():
        app = SpeechExtractorProcess(SimpleNamespace()).create_app(
            SpeechExtractorWorker
        )
        endpoint = next(r.endpoint for r in app.routes if r.path.endswith("/extract"))
        start = SpeechExtractorInitializeRequest(session_id="resume")
        for expected_speech, expected_sequence in [(0, 1), (1, 2)]:
            ws = EndpointSocket()
            await ws.input.put(start.to_msgpack())
            task = asyncio.create_task(endpoint(ws))
            try:
                await harness.push(ws, models, 1, 12)
                await harness.until(lambda ws=ws: bool(ws.output))
                result = ws.output[0]
                assert result.speech_id == expected_speech
                assert result.sequence_id == expected_sequence
                assert not result.confirmed
            finally:
                await harness.stop(task)
            start = SpeechExtractorInitializeRequest(
                session_id=start.session_id,
                start_speech_id=result.speech_id + 1,
                sequence_offset=result.sequence_id,
            )

    asyncio.run(run())
