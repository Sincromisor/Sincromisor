"""差分の一度だけの投入・接続分離・確定解放・欠測スコアを検証する。"""

import json

import numpy as np
import pytest
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognition_input import RecognitionInput
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor
from speech_recognizer_cpu.worker import CPUSession


class Model:
    def __init__(self):
        self.segments = []
        self.fail = False
        self.closed = 0

    def new_session(self):
        return self

    def close(self):
        self.closed += 1

    def decode(self, pcm, *, final):
        if self.fail:
            raise RuntimeError("inference failed")
        self.segments.append(pcm)
        return "確定" if final else ""


def send(session, audio, samples, sequence, *, confirmed=False, speech=1):
    request = SpeechExtractorResult(
        session_id="same-id",
        speech_id=speech,
        sequence_id=sequence,
        start_at=1,
        confirmed=confirmed,
        voice=np.array(samples, dtype=np.int16),
    )
    audio.append(request)
    try:
        return session.recognize(request)[0]
    finally:
        audio.release_confirmed()


def test_cumulative_input_delta_once_connection_isolation_and_reset():
    model = Model()
    processor = RecognizerPostProcessor(ProperNounDictionary.empty())
    first, second = (
        CPUSession(model.new_session, processor, "tinyasr"),
        CPUSession(model.new_session, processor, "tinyasr"),
    )
    a, b = RecognitionInput(), RecognitionInput()
    partial = send(first, a, [1, 2], 3)
    assert partial.result == [("", None)]
    assert (partial.sequence_id, partial.confirmed) == (3, False)
    send(second, b, [9], 3)
    final = send(first, a, [3, 4], 7, confirmed=True)
    assert final.result == [("確定", None)]
    assert first.processed_samples == 0
    assert model.closed == 1
    send(first, a, [5], 9, confirmed=True, speech=2)
    send(second, b, [8], 7, confirmed=True)
    actual = [np.frombuffer(pcm, dtype=np.int16).tolist() for pcm in model.segments]
    assert actual == [[1, 2], [9], [3, 4], [5], [8]]
    assert model.closed == 3
    assert SpeechRecognizerResult.from_msgpack(final.to_msgpack()) == final
    assert json.loads(final.to_json())["recognizedResult"] == [["確定", None]]


def test_failed_final_never_uses_partial_and_releases_decoder():
    model = Model()
    session = CPUSession(
        model.new_session,
        RecognizerPostProcessor(ProperNounDictionary.empty()),
        "tinyasr",
    )
    audio = RecognitionInput()
    send(session, audio, [1], 1)
    model.fail = True
    with pytest.raises(RuntimeError, match="inference failed"):
        send(session, audio, [2], 2, confirmed=True)
    assert session.processed_samples == 0
    model.fail = False
    assert model.closed == 1
    session = CPUSession(
        model.new_session,
        RecognizerPostProcessor(ProperNounDictionary.empty()),
        "tinyasr",
    )
    send(session, audio, [3], 3, confirmed=True, speech=2)
    assert np.frombuffer(model.segments[-1], dtype=np.int16).tolist() == [3]


def test_disconnect_releases_pending_audio_even_when_session_is_retained():
    model = Model()
    session = CPUSession(
        model.new_session,
        RecognizerPostProcessor(ProperNounDictionary.empty()),
        "tinyasr",
    )
    audio = RecognitionInput()
    send(session, audio, [1, 2], 1)
    session.close()
    assert model.closed == 1
    assert session.processed_samples == 0
    with pytest.raises(RuntimeError, match="closed"):
        send(session, audio, [3], 2)
