"""VOICEVOX以外の逐次音声を識別し、生成時と保存済みWAVで同じ区間契約を使う。"""

import hashlib
from collections.abc import Generator
from typing import TYPE_CHECKING

from sincro_models import (
    VoiceSynthesizerChunk,
    VoiceSynthesizerRequest,
    VoiceSynthesizerResult,
)

from .analysis_cache import CacheRequest
from .cache_policy import CachePolicy
from .local_engine import LocalEngine
from .voice_stream import AudioBlock, StreamContext, pcm_chunks
from .wav_stream import PCM_CHUNK_BYTES, iter_pcm

if TYPE_CHECKING:
    from .VoiceSynthesizer.VoiceCacheManager import VoiceCacheManager


def local_key(
    request: VoiceSynthesizerRequest, engine: LocalEngine, policy: CachePolicy
) -> CacheRequest | None:
    """固定した合成条件を特定できる場合だけ、本文の既存キーに専用の接頭辞を付ける。"""
    if not engine.identity or not policy.accepts(request.message):
        return None
    digest = hashlib.sha256(engine.identity.encode()).hexdigest()
    return CacheRequest(
        **request.model_dump(),
        prefix=f"local-pcm-v1/{engine.name}/{digest}/",
        analyzer_digest=None,
    )


def _restored(result: VoiceSynthesizerResult) -> Generator[AudioBlock]:
    """旧形式の混入を検出し、WAV全体の検証を終えるまで昇格を保留する。"""
    if result.query is not None or result.mora_queue:
        raise ValueError("Unexpected local synthesis metadata")
    parts = (
        result.voice[i : i + PCM_CHUNK_BYTES]
        for i in range(0, len(result.voice), PCM_CHUNK_BYTES)
    )
    for pcm in iter_pcm(parts):
        yield AudioBlock(pcm)


def local_stream(
    manager: VoiceCacheManager,
    engine: LocalEngine,
    request: VoiceSynthesizerRequest,
    context: StreamContext,
) -> Generator[VoiceSynthesizerChunk]:
    """正常終端の送信後だけ、保存担当に完成WAVの生成またはS3からの昇格を依頼する。"""
    key = local_key(request, engine, manager.policy)
    cached = manager.load_cached_voice(key, context) if key is not None else None
    context.result = cached
    source = (
        _restored(cached)
        if cached is not None
        else engine.audio(request.message, context.cancelled)
    )
    pcm = bytearray() if key is not None and cached is None else None
    yield from pcm_chunks(request, context, source, pcm)
    if key is None or context.cancelled.is_set():
        return
    if pcm is not None:
        manager.save_generated_voice(key, None, pcm, context)
    elif cached is not None and context.cache_source == "s3":
        manager.save_cached_voice(key, cached, context)
