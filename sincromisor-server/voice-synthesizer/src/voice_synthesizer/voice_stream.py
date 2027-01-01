"""完成WAVキャッシュと逐次PCMを同じ区間契約へ接続する。保存は正常EOF後に限る。"""

from collections.abc import Generator, Iterator
from dataclasses import dataclass, field
from threading import Event
from time import perf_counter
from typing import TYPE_CHECKING

from sincro_models import (
    VoiceSynthesizerChunk,
    VoiceSynthesizerMora,
    VoiceSynthesizerRequest,
    VoiceSynthesizerResult,
    VoiceVoxQuery,
)
from voice_synthesizer.analysis_cache import AnalysisCache, cache_request
from voice_synthesizer.cache_policy import DEFAULT_CACHE_POLICY, CachePolicy
from voice_synthesizer.streaming_mora_timing import build_streaming_mora_queue
from voice_synthesizer.wav_stream import MAX_PCM_BYTES, PCM_CHUNK_BYTES, iter_pcm

if TYPE_CHECKING:
    from voice_synthesizer.VoiceSynthesizer.VoiceCacheManager import VoiceCacheManager


@dataclass
class StreamContext:
    """要求番号・取消・診断IDと、取得元・処理段階・完成結果を要求内で共有する。"""

    request_id: int
    cancelled: Event
    ids: dict[str, object]
    operation: str = "process"
    cache_source: str = "generated"
    engine: str = "voicevox"
    result: VoiceSynthesizerResult | None = None
    query: VoiceVoxQuery | None = None
    speaking_time: float = 0.0
    analysis: AnalysisCache | None = None
    # 要求受理時の単調時計（秒）と先頭データ送信完了までの時間（ms）。
    # 先頭データが未送信の場合は ttfa_ms が None のまま残る。
    started: float = field(default_factory=perf_counter)
    ttfa_ms: float | None = None
    attempt_id: int = 1
    sent_sequence: int = 0
    sent_samples: int = 0
    sent_final: bool = False


def _cached_pcm(
    result: VoiceSynthesizerResult,
) -> Generator[tuple[VoiceVoxQuery, bytes]]:
    """保存済みWAVも同じ検証・100ms区間化を通し、破損時は正常完了を返さない。"""
    parts = (
        result.voice[index : index + PCM_CHUNK_BYTES]
        for index in range(0, len(result.voice), PCM_CHUNK_BYTES)
    )
    if result.query is None:
        raise ValueError("Missing VOICEVOX query")
    for pcm in iter_pcm(parts):
        yield result.query, pcm


def stream_voice(
    manager: VoiceCacheManager,
    request: VoiceSynthesizerRequest,
    context: StreamContext,
    *,
    policy: CachePolicy = DEFAULT_CACHE_POLICY,
) -> Iterator[VoiceSynthesizerChunk]:
    """一要求を有限長PCMへ変換する。反復のclose/取消/失敗は保存・finalを飛ばす。"""
    analysis = context.analysis
    key_request = (
        cache_request(request, analysis, streaming=True)
        if policy.accepts(request.message)
        else None
    )
    cached = (
        manager.load_cached_voice(key_request, context)
        if key_request is not None
        else None
    )
    if cached is not None and analysis is not None and manager.analyzer is not None:
        manager.analyzer.confirm_cache_hit(context.ids)
    context.result = cached
    source = (
        _cached_pcm(cached)
        if cached is not None
        else manager.vsynth.generate_pcm(
            request, context.cancelled, context.ids, analysis
        )
    )
    full_pcm = bytearray() if cached is None and key_request is not None else None
    yield from pcm_chunks(request, context, _voicevox_audio(source, context), full_pcm)

    # 正常終端の送信後にだけ反復を再開するため、取消済み要求は保存されない。
    if context.cancelled.is_set():
        return
    if cached is None:
        if (
            full_pcm is not None
            and key_request is not None
            and context.query is not None
            and key_request.accepts(analysis)
        ):
            manager.save_generated_voice(key_request, context.query, full_pcm, context)
    elif key_request is not None and context.cache_source == "s3":
        # S3命中も全WAVを検証してから昇格し、破損や取消済み音声をRedisへ広げない。
        manager.save_cached_voice(key_request, cached, context)


@dataclass(frozen=True)
class AudioBlock:
    """48kHz・モノラル・符号付き16ビットPCM。口形情報は先頭だけに添えられる。"""

    pcm: bytes
    moras: list[VoiceSynthesizerMora] = field(default_factory=list)


def _voicevox_audio(
    source: Generator[tuple[VoiceVoxQuery, bytes]], context: StreamContext
) -> Generator[AudioBlock]:
    """VOICEVOXのクエリを保存と診断に残し、区間配信には音声と口形だけを渡す。"""
    try:
        for query, pcm in source:
            first = context.query is None
            context.query = query
            yield AudioBlock(pcm, build_streaming_mora_queue(query) if first else [])
    finally:
        source.close()


def pcm_chunks(
    request: VoiceSynthesizerRequest,
    context: StreamContext,
    source: Generator[AudioBlock],
    full_pcm: bytearray | None = None,
) -> Generator[VoiceSynthesizerChunk]:
    """エンジンの出力を最大100msに分ける。正常な非空のEOFでだけ終端を送る。"""
    sequence = offset = 0
    try:
        for block in source:
            if (
                not block.pcm
                or len(block.pcm) % 2
                or offset * 2 + len(block.pcm) > MAX_PCM_BYTES
            ):
                raise ValueError("Invalid PCM size")
            for start in range(0, len(block.pcm), PCM_CHUNK_BYTES):
                if context.cancelled.is_set():
                    raise InterruptedError("Synthesis cancelled")
                pcm = block.pcm[start : start + PCM_CHUNK_BYTES]
                if full_pcm is not None:
                    full_pcm.extend(pcm)
                yield VoiceSynthesizerChunk(
                    request_id=context.request_id,
                    speech_id=request.speech_id,
                    attempt_id=context.attempt_id,
                    cancelled=False,
                    sequence=sequence,
                    sample_offset=offset,
                    final=False,
                    pcm=pcm,
                    message=request.message if sequence == 0 else "",
                    mora_queue=block.moras if sequence == 0 else [],
                )
                sequence += 1
                offset += len(pcm) // 2
    finally:
        source.close()
    if context.cancelled.is_set():
        raise InterruptedError("Synthesis cancelled")
    if offset == 0:
        raise ValueError("Empty synthesis")
    context.speaking_time = offset / 48000
    yield VoiceSynthesizerChunk(
        request_id=context.request_id,
        speech_id=request.speech_id,
        attempt_id=context.attempt_id,
        cancelled=False,
        sequence=sequence,
        sample_offset=offset,
        final=True,
        pcm=b"",
        message="",
        mora_queue=[],
    )
