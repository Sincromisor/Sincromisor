"""初期化要求が実際の抽出処理へ引き継がれることを確認する。"""

import asyncio
from pathlib import Path

import pytest
import test_chunk_buffer as harness
from pydantic import ValidationError
from sincro_models import SpeechExtractorInitializeRequest
from speech_extractor.models import SpeechExtractorProcessArgument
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
        args = SpeechExtractorProcessArgument(
            host="127.0.0.1",
            port=8002,
            public_bind_host="speech-extractor",
            public_bind_port=8002,
            consul_agent_host=None,
            consul_agent_port=None,
            log_file=None,
            vad_min_speech_ms=320,
        )
        app = SpeechExtractorProcess(args).create_app(SpeechExtractorWorker)
        endpoint = next(r.endpoint for r in app.routes if r.path.endswith("/extract"))
        start = SpeechExtractorInitializeRequest(session_id="resume")
        for expected_speech, expected_sequence in [(0, 1), (1, 2)]:
            ws = EndpointSocket()
            await ws.input.put(start.to_msgpack())
            task = asyncio.create_task(endpoint(ws))
            try:
                await harness.push(ws, models, 1, 12)
                assert not ws.output
                await harness.push(ws, models, 1, 8)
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


def test_vad_startup_settings_are_validated(monkeypatch):
    monkeypatch.setenv("SINCRO_EXTRACTOR_VAD_START_THRESHOLD", "0.7")
    monkeypatch.setenv("SINCRO_EXTRACTOR_VAD_MIN_SPEECH_MS", "160")
    monkeypatch.setattr(
        "sys.argv", ["extractor", "--public-bind-host", "speech-extractor"]
    )
    args = SpeechExtractorProcessArgument.argparse()
    assert args.vad_onset.start_threshold == 0.7
    assert args.vad_onset.min_speech_ms == 160
    for field, value in [
        ("vad_start_threshold", 0.1),
        ("vad_start_threshold", float("nan")),
        ("vad_start_threshold", 1.1),
        ("vad_min_speech_ms", 31),
        ("vad_min_speech_ms", 501),
    ]:
        with pytest.raises(ValidationError):
            SpeechExtractorProcessArgument.model_validate(
                {**args.model_dump(), field: value}
            )
