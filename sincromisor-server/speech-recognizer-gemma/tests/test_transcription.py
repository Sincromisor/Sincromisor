"""固定音声要求の完全性と、HTTPの失敗を確定文へ変換しない境界を確認する。"""

import asyncio
import base64
import io
import wave

import numpy as np
import pytest
from aiohttp import web
from http_fixture import VALID_USAGE, endpoint
from speech_recognizer_gemma.transcription import (
    GemmaTranscriber,
    audio_parts,
    transcription_body,
)


def test_all_samples_are_contiguous_wav_parts() -> None:
    pcm = np.arange(70 * 16000 + 3, dtype="<i2")
    recovered = bytearray()
    sizes = []
    for part in audio_parts(pcm):
        audio = part["input_audio"]
        assert isinstance(audio, dict)
        assert audio["format"] == "wav"
        with wave.open(io.BytesIO(base64.b64decode(audio["data"])), "rb") as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
                16000,
                1,
                2,
            )
            sizes.append(wav.getnframes())
            recovered.extend(wav.readframes(wav.getnframes()))
    assert sizes == [480000, 480000, 160003]
    assert bytes(recovered) == pcm.tobytes()
    body = transcription_body(pcm)
    assert body["temperature"] == 0
    assert body["seed"] == 123
    assert body["max_tokens"] == 1024
    assert body["cache_prompt"] is False
    assert body["stream"] is False


@pytest.mark.parametrize(
    ("payload", "status"),
    [
        ({"choices": [{"message": {"content": ""}, "finish_reason": "stop"}]}, 200),
        (
            {"choices": [{"message": {"content": "途中"}, "finish_reason": "length"}]},
            200,
        ),
        (
            {
                "choices": [{"message": {"content": "途中"}, "finish_reason": "stop"}],
                "truncated": True,
            },
            200,
        ),
        ({"choices": []}, 200),
        ({"error": "private model details"}, 400),
        ({"error": "private model details"}, 503),
    ],
)
def test_invalid_http_never_becomes_a_transcript(payload: object, status: int) -> None:
    async def check() -> None:
        async def handler(_request: web.Request) -> web.StreamResponse:
            return web.json_response({"usage": VALID_USAGE, **payload}, status=status)

        async with endpoint(handler) as (client, origin):
            with pytest.raises(
                RuntimeError, match="Gemma transcription failed"
            ) as failed:
                await GemmaTranscriber(client, origin).transcribe(
                    np.zeros(160, dtype="<i2")
                )
            assert "private model details" not in str(failed.value)
            assert failed.value.__context__ is None

    asyncio.run(check())


def test_valid_transcript_comes_from_one_audio_request() -> None:
    async def check() -> None:
        calls = []

        async def handler(request: web.Request) -> web.StreamResponse:
            calls.append(await request.json())
            return web.json_response(
                {
                    "usage": VALID_USAGE,
                    "choices": [
                        {"message": {"content": "確定した文"}, "finish_reason": "stop"}
                    ],
                }
            )

        async with endpoint(handler) as (client, origin):
            result = await GemmaTranscriber(client, origin).transcribe(
                np.zeros(70 * 16000, dtype="<i2")
            )
            assert result == "確定した文"
            assert len(calls) == 1
            parts = calls[0]["messages"][0]["content"]
            assert len(parts) == 4
            assert parts[0]["text"] == "聞こえた日本語をそのまま文字に起こしてください"

    asyncio.run(check())


@pytest.mark.parametrize(
    "usage",
    [
        {**VALID_USAGE, "total_tokens": 4097},
        {**VALID_USAGE, "prompt_tokens": 4096},
        {**VALID_USAGE, "completion_tokens": 1025},
        {**VALID_USAGE, "total_tokens": 109},
        {**VALID_USAGE, "prompt_tokens_details": {"cached_tokens": 1}},
        None,
    ],
)
def test_stop_does_not_hide_invalid_context(usage: object) -> None:
    async def check() -> None:
        async def handler(_request: web.Request) -> web.StreamResponse:
            return web.json_response(
                {
                    "choices": [
                        {"message": {"content": "途中の文"}, "finish_reason": "stop"}
                    ],
                    "usage": usage,
                }
            )

        async with endpoint(handler) as (client, origin):
            with pytest.raises(RuntimeError, match="Gemma transcription failed"):
                await GemmaTranscriber(client, origin).transcribe(
                    np.zeros(160, dtype="<i2")
                )

    asyncio.run(check())


@pytest.mark.parametrize("content", [b"{invalid", b" " * ((1 << 20) + 1)])
def test_malformed_or_oversize_response_fails(content: bytes) -> None:
    async def check() -> None:
        async def handler(_request: web.Request) -> web.StreamResponse:
            return web.Response(body=content)

        async with endpoint(handler) as (client, origin):
            with pytest.raises(RuntimeError, match="Gemma transcription failed"):
                await GemmaTranscriber(client, origin).transcribe(
                    np.zeros(160, dtype="<i2")
                )

    asyncio.run(check())
