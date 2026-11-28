"""全PCMを連続した音声部分へ分け、単一の取消可能なHTTP要求で確定転写する。"""

import asyncio
import base64
import io
import wave
from traceback import clear_frames
from typing import Literal

import aiohttp
import numpy as np
from pydantic import BaseModel, Field, ValidationError

MODEL_ALIAS = "gemma-4-E4B-it"
CLIP_SAMPLES = 30 * 16000
MAX_RESPONSE_BYTES = 1 << 20


def audio_parts(pcm: np.ndarray) -> list[dict[str, object]]:
    """16kHzモノラルの全標本を順序どおり30秒以下のWAVへ収める。端数も捨てない。"""
    if pcm.ndim != 1 or pcm.dtype != np.dtype("<i2") or not pcm.size:
        raise ValueError("Transcription requires non-empty mono s16le PCM")
    parts: list[dict[str, object]] = []
    try:
        for start in range(0, pcm.size, CLIP_SAMPLES):
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(16000)
                wav.writeframes(pcm[start : start + CLIP_SAMPLES].tobytes())
            parts.append(
                {
                    "type": "input_audio",
                    "input_audio": {
                        "format": "wav",
                        "data": base64.b64encode(buffer.getvalue()).decode("ascii"),
                    },
                }
            )
        return parts
    finally:
        del pcm


def transcription_body(pcm: np.ndarray) -> dict[str, object]:
    """比較で固定した転写条件だけを使い、原稿・履歴・CPUの仮説を要求へ入れない。"""
    try:
        return {
            "model": MODEL_ALIAS,
            "temperature": 0,
            "seed": 123,
            "max_tokens": 1024,
            "cache_prompt": False,
            "stream": False,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": "聞こえた日本語をそのまま文字に起こしてください",
                        },
                        *audio_parts(pcm),
                    ],
                }
            ],
        }
    finally:
        del pcm


class TranscriptionMessage(BaseModel):
    """応答境界で転写本文の型を検査する。空白だけの本文は呼出側で拒否する。"""

    content: str


class TranscriptionChoice(BaseModel):
    """正常停止だけを受理し、途中終了や明示された切捨てを拒否する。"""

    message: TranscriptionMessage
    finish_reason: Literal["stop"]
    truncated: Literal[False] = False


class PromptTokenDetails(BaseModel):
    """音声転写で要求したキャッシュ無効が適用されたことを確認する。"""

    cached_tokens: Literal[0]


class TranscriptionUsage(BaseModel):
    """専用サーバーの4096文脈と1024生成上限を超える応答を拒否する。"""

    prompt_tokens: int = Field(gt=0, lt=4096)
    completion_tokens: int = Field(gt=0, le=1024)
    total_tokens: int = Field(gt=0, le=4096)
    prompt_tokens_details: PromptTokenDetails


class TranscriptionResponse(BaseModel):
    """一つの確定転写だけを受理するHTTP応答境界。"""

    usage: TranscriptionUsage
    choices: list[TranscriptionChoice] = Field(min_length=1, max_length=1)
    truncated: Literal[False] = False


async def read_transcription(response: aiohttp.ClientResponse) -> str:
    """本文サイズと正常完了を検査し、失敗時にモデル本文を例外へ含めない。"""
    if response.status != 200:
        raise ValueError("Transcription HTTP response failed")
    payload = bytearray()
    async for chunk in response.content.iter_chunked(65536):
        payload.extend(chunk)
        if len(payload) > MAX_RESPONSE_BYTES:
            raise ValueError("Transcription response exceeds limit")
    value = None
    try:
        value = TranscriptionResponse.model_validate_json(payload, strict=True)
    except ValidationError:
        pass
    # 解析例外が本文を保持しないよう、例外処理を抜けてから固定文で失敗させる。
    if value is None or not value.choices[0].message.content.strip():
        raise ValueError("Transcription was empty, invalid or incomplete")
    if (
        value.usage.prompt_tokens + value.usage.completion_tokens
        != value.usage.total_tokens
    ):
        raise ValueError("Transcription token counts are inconsistent")
    return value.choices[0].message.content


class GemmaTranscriber:
    """転写用クライアントを借り、HTTP使用終了後にだけ音声の借用を終える。再試行はしない。"""

    def __init__(self, client: aiohttp.ClientSession, origin: str) -> None:
        self.client = client
        self.url = origin.rstrip("/") + "/chat/completions"

    async def transcribe(self, pcm: np.ndarray) -> str:
        """取消はHTTPコンテキストの終了まで伝播させ、接続側へ本文を残さないエラーを返す。"""
        failed = False
        body = None
        try:
            body = transcription_body(pcm)
            async with self.client.post(
                self.url, json=body, allow_redirects=False
            ) as response:
                return await read_transcription(response)
        except asyncio.CancelledError as error:
            clear_frames(error.__traceback__)
            raise
        except (aiohttp.ClientError, TimeoutError, ValueError) as error:
            clear_frames(error.__traceback__)
            failed = True
        finally:
            # HTTP例外を呼出側が保持しても、大きなPCMとbase64を参照し続けない。
            del pcm
            del body
        if failed:
            raise RuntimeError("Gemma transcription failed")
        raise RuntimeError("Gemma transcription did not complete")
