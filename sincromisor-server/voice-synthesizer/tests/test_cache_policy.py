"""合成方式によらず対象外の本文を保存せず、正常終端と取消を保つ。"""

from threading import Event
from unittest.mock import Mock

import pytest
from sincro_models import VoiceSynthesizerRequest
from test_cache_promotion import cache_result
from voice_synthesizer.cache_policy import CachePolicy
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager


@pytest.mark.parametrize(
    ("mode", "size", "eligible"),
    [("all", 17, True), ("short", 16, True), ("short", 17, False), ("off", 1, False)],
)
def test_message_policy(mode, size, eligible, monkeypatch):
    manager = object.__new__(VoiceCacheManager)
    manager.policy = CachePolicy(mode)
    manager.log_synthesis = False
    manager.logger = Mock()
    read = Mock(return_value=None)
    writer = Mock()
    manager.cache_writer = writer
    monkeypatch.setattr(manager, "load_cached_voice", read)
    result = cache_result()
    synth = Mock()
    synth.generate.return_value = result
    synth.generate_pcm.side_effect = lambda *_: (
        part for part in [(result.query, b"\0" * 9600)]
    )
    manager.vsynth = synth
    request = VoiceSynthesizerRequest(message="字" * size, speech_id=1, style_id=3)
    assert manager.get_voice(request) is result
    chunks = list(manager.stream_voice(request, StreamContext(1, Event(), {})))
    assert chunks[-1].final
    assert chunks[0].pcm
    assert read.call_count == (2 if eligible else 0)
    assert (
        writer.submit.call_count == writer.submit_generated.call_count == int(eligible)
    )
    cancelled = Event()
    cancelled.set()
    with pytest.raises(InterruptedError):
        list(manager.stream_voice(request, StreamContext(2, cancelled, {})))
    assert writer.submit_generated.call_count == int(eligible)
