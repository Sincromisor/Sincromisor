"""モーラのない合成でも通番、本文、標本位置と終了判定を維持する。"""

from threading import Event

import pytest
from sincro_models import VoiceSynthesizerRequest
from voice_synthesizer.voice_stream import AudioBlock, StreamContext, pcm_chunks


def test_without_moras():
    request = VoiceSynthesizerRequest(message="こんにちは", speech_id=2, style_id=0)
    context = StreamContext(3, Event(), {})
    chunks = list(
        pcm_chunks(request, context, (AudioBlock(bytes(n)) for n in [9602, 480]))
    )
    assert [(c.sequence, c.sample_offset, c.final) for c in chunks] == [
        (0, 0, False),
        (1, 4800, False),
        (2, 4801, False),
        (3, 5041, True),
    ]
    assert [c.message for c in chunks] == ["こんにちは", "", "", ""]
    assert all(not c.mora_queue for c in chunks)
    assert context.speaking_time == 5041 / 48000


def test_close_source():
    stopped = Event()

    def source():
        try:
            yield AudioBlock(bytes(9602))
        finally:
            stopped.set()

    request = VoiceSynthesizerRequest(message="取消", speech_id=2, style_id=0)
    context = StreamContext(1, Event(), {})
    stream = pcm_chunks(request, context, source())
    next(stream)
    context.cancelled.set()
    with pytest.raises(InterruptedError):
        next(stream)
    assert stopped.is_set()
