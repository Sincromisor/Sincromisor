"""要求時の解析版をRedis・S3の読取、非同期保存、昇格の全段階で照合する。"""

import io
import logging
from threading import Event
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError
from botocore.response import StreamingBody
from test_cache_writer import make_writer, request
from test_streaming_audio import query, wav_bytes
from voice_synthesizer.analysis_cache import (
    AnalysisCache,
    AnalyzerVersion,
    cache_request,
)
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager, VoiceSynthesizer

VERSION = AnalyzerVersion("mecari", "m1-r1-d1")


@pytest.fixture(params=[True, False], ids=["stream", "complete"])
def streaming(request):
    return request.param


@pytest.fixture
def caches(monkeypatch):
    """保存先だけをメモリーに置き換え、生成・コピー・直列化・昇格を通す。"""
    writer, redis, s3 = make_writer(monkeypatch)
    memory, objects = {}, {}

    def read(**kwargs):
        if kwargs["Key"] not in objects:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        data = objects[kwargs["Key"]]
        return {"Body": StreamingBody(io.BytesIO(data), len(data))}

    redis.get.side_effect = memory.get
    redis.set.side_effect = lambda key, value, **_: memory.update({key: value})
    s3.get_object.side_effect = read
    s3.put_object.side_effect = lambda **kw: objects.update(
        {kw["Key"]: kw["Body"].read()}
    )
    manager = object.__new__(VoiceCacheManager)
    manager.redis = redis
    manager.s3_client = s3
    manager.cache_writer = writer
    manager.logger = logging.getLogger("sincro.test_cache")
    manager.log_synthesis = False
    manager.bucket_name = "voice-synthesizer"
    synth = manager.vsynth = VoiceSynthesizer()
    wav = wav_bytes(b"\1\0" * 4800)
    monkeypatch.setattr(
        synth, "audio_query", Mock(side_effect=lambda *a, **kw: query())
    )
    monkeypatch.setattr(synth, "query_synthesis", Mock(return_value=wav))
    monkeypatch.setattr(synth, "query_synthesis_stream", lambda *_: (x for x in [wav]))
    try:
        yield manager, memory, objects
    finally:
        writer.close()
        synth.close()


def run(manager, streaming, analysis, req):
    if streaming:
        context = StreamContext(1, Event(), {}, analysis=analysis)
        assert list(manager.stream_voice(req, context))[-1].final
    else:
        assert manager.get_voice(req, analysis=analysis).voice
    writer = manager.cache_writer
    with writer._condition:  # noqa: SLF001  # reason: 反復取得前に非同期保存の完了を待つ。
        assert writer._condition.wait_for(lambda: writer._count == 0, timeout=3)  # noqa: SLF001  # reason: 予約中の保存も待つ。


def test_keys_and_promotion(caches, streaming):
    manager, memory, objects = caches
    req = request()
    original = req.model_dump()
    run(manager, streaming, None, req)
    prefix = "streaming-pcm-v2/0.1/0.1/" if streaming else ""
    assert set(memory) == {prefix + req.redis_key()}
    assert set(objects) == {prefix + req.s3_key()}
    for version in (
        VERSION,
        AnalyzerVersion("voicevox", VERSION.version),
        AnalyzerVersion("mecari", "m2-r1-d1"),
        AnalyzerVersion("mecari", "m1-r2-d1"),
        AnalyzerVersion("mecari", "m1-r1-d2"),
        AnalyzerVersion("mecari", "../辞書\n" * 500),
    ):
        analysis = AnalysisCache(version, version, False)
        run(manager, streaming, analysis, req)
        key = cache_request(req, analysis, streaming=streaming)
        assert key is not None
        assert key.redis_key() in memory
        assert key.s3_key() in objects
        assert key.s3_key().isascii()
        assert len(key.s3_key()) < 1024
    assert len(objects) == len(memory) == 7
    assert manager.vsynth.audio_query.call_count == 7
    assert req.model_dump() == original

    memory.clear()
    for _ in range(2):
        run(manager, streaming, AnalysisCache(VERSION), req)
    assert manager.vsynth.audio_query.call_count == 7
    assert manager.s3_client.get_object.call_count == 8
    assert manager.s3_client.put_object.call_count == 7
    assert len(memory) == 1
    req.pre_phoneme_length = 0
    run(manager, streaming, AnalysisCache(VERSION, VERSION, False), req)
    assert manager.vsynth.audio_query.call_count == 8


@pytest.mark.parametrize(
    ("actual", "fallback"),
    [
        (VERSION, True),
        (AnalyzerVersion("voicevox", "voicevox-v1"), True),
        (None, True),
        (None, False),
        (VERSION, None),
        (AnalyzerVersion("mecari", " "), False),
        (AnalyzerVersion("mecari", "m2-r1-d1"), False),
        (AnalyzerVersion("voicevox", VERSION.version), False),
    ],
)
def test_failed_or_changed_analysis_is_not_saved(caches, streaming, actual, fallback):
    manager, memory, objects = caches
    analysis = AnalysisCache(VERSION)

    def fetch(*_args, **_kwargs):
        analysis.actual, analysis.fallback = actual, fallback
        return query()

    manager.vsynth.audio_query.side_effect = fetch
    run(manager, streaming, analysis, request())
    assert not memory
    assert not objects
    manager.vsynth.audio_query.assert_called_once()


def test_missing_status_bypasses_both_stores(caches, streaming):
    manager, memory, objects = caches
    for expected in (None, AnalyzerVersion("mecari", ""), AnalyzerVersion(" ", "v1")):
        run(manager, streaming, AnalysisCache(expected, VERSION, False), request())
    manager.redis.get.assert_not_called()
    manager.s3_client.get_object.assert_not_called()
    assert not memory
    assert not objects
