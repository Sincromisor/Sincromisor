"""共通キャッシュの再生とエンジン固有の識別、取消時の保存抑止を検証する。"""

from dataclasses import replace
from threading import Event
from unittest.mock import Mock

from sincro_models import VoiceSynthesizerResult
from test_cache_writer import make_writer, request
from voice_synthesizer.cache_policy import CachePolicy
from voice_synthesizer.local_engine import ChibiOptions, IrodoriOptions
from voice_synthesizer.local_stream import local_key, local_stream
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager


def test_key_separation():
    engines = [
        ChibiOptions().engine(),
        ChibiOptions(chibi_voice="yamato").engine(),
        ChibiOptions(chibi_precision="int4").engine(),
        IrodoriOptions().engine(),
        IrodoriOptions(irodori_codec_decoder="original").engine(),
    ]
    keys = [local_key(request(), engine, CachePolicy()) for engine in engines]
    assert len({k.redis_key() for k in keys if k}) == len(keys)
    assert len({k.s3_key() for k in keys if k}) == len(keys)
    assert (
        local_key(request(), replace(engines[0], identity=None), CachePolicy()) is None
    )
    for policy in [CachePolicy("short", 2), CachePolicy("off")]:
        assert local_key(request(), engines[0], policy) is None


def test_local_roundtrip(monkeypatch):
    writer, redis, s3 = make_writer(monkeypatch)
    manager = object.__new__(VoiceCacheManager)
    manager.cache_writer = writer
    reader = Mock(return_value=None)
    monkeypatch.setattr(manager, "load_cached_voice", reader)
    worker = Mock()
    worker.synthesize.side_effect = lambda *a, **kw: (bytes(9600) for _ in range(2))
    engine = replace(ChibiOptions().engine(), worker=worker)
    try:
        cancelled = local_stream(
            manager, engine, request(), StreamContext(1, Event(), {})
        )
        next(cancelled)
        cancelled.close()
        original = list(
            local_stream(manager, engine, request(), StreamContext(2, Event(), {}))
        )
    finally:
        writer.close()
    redis.set.assert_called_once()
    s3.put_object.assert_called_once()
    value = VoiceSynthesizerResult.from_msgpack(redis.set.call_args.args[1])
    assert value.query is None
    assert not value.mora_queue
    reader.return_value = value
    context = StreamContext(2, Event(), {}, cache_source="s3")
    promote = Mock()
    monkeypatch.setattr(manager, "save_cached_voice", promote)
    assert list(local_stream(manager, engine, request(), context)) == original
    promote.assert_called_once()
    assert worker.synthesize.call_count == 2
