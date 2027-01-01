"""TinyASRのイベント・資源管理と固定モデルを使った逐次処理を確認する。"""

import os
import wave
from pathlib import Path

import numpy as np
import pytest
from speech_recognizer_cpu import tinyasr_model
from speech_recognizer_cpu.tinyasr_events import TinyASRHypothesis
from speech_recognizer_cpu.tinyasr_model import TinyASRModel


def test_hypothesis_commit_and_replace() -> None:
    hypothesis = TinyASRHypothesis()
    assert hypothesis.update(b"[]") == ""
    assert (
        hypothesis.update(
            b'[{"type":"partial","open":[{"text":"one"}],"tail":[{"text":"two"}]}]'
        )
        == "one two"
    )
    assert (
        hypothesis.update(
            b'[{"type":"commit","words":[{"text":"one"}]},'
            b'{"type":"partial","open":[{"text":"three","join":true}],"tail":[]}]'
        )
        == "onethree"
    )
    assert (
        hypothesis.update(
            b'[{"type":"commit","words":[{"text":"four"}]},'
            b'{"type":"partial","open":[],"tail":[]}]'
        )
        == "one four"
    )
    assert (
        hypothesis.update(b'[{"type":"replace","words":[{"text":"final"}]}]') == "final"
    )


class FakeLibrary:
    def __init__(self) -> None:
        self.next_handle = 2
        self.freed_sessions = []
        self.freed_models = []
        self.samples = []
        self.fail = False

    def load(self, directory, threads):
        assert threads == 2
        return 1

    def new_session(self, model, beam):
        assert (model, beam) == (1, 4)
        handle = self.next_handle
        self.next_handle += 1
        return handle

    def push(self, session, pcm):
        assert pcm.dtype == np.float32
        self.samples.append((session, pcm.tolist()))
        if self.fail:
            raise RuntimeError("native failure")
        return b'[{"type":"partial","open":[{"text":"pending"}],"tail":[]}]'

    def finish(self, session):
        return b'[{"type":"commit","words":[{"text":"final"}]}]'

    def free_session(self, session):
        self.freed_sessions.append(session)

    def free_model(self, model):
        self.freed_models.append(model)


@pytest.fixture
def fake_library(monkeypatch):
    native = FakeLibrary()
    monkeypatch.setattr(tinyasr_model, "verify_assets", lambda _: None)
    monkeypatch.setattr(tinyasr_model, "TinyASRLibrary", lambda _: native)
    return native


def test_native_session_lifetime_and_pcm(fake_library) -> None:
    model = TinyASRModel(Path("."), threads=2, beam=4)
    first, second = model.new_session(), model.new_session()
    data = np.array([-32768, 0, 16384], dtype="<i2").tobytes()
    assert first.decode(data, final=False) == "pending"
    assert first.decode(b"", final=True) == "final"
    assert second.decode(b"", final=False) == ""
    assert fake_library.samples == [(2, [-1, 0, 0.5])]
    assert fake_library.freed_sessions == [2]
    with pytest.raises(RuntimeError, match="active sessions"):
        model.close()
    second.close()
    second.close()
    model.close()
    model.close()
    assert fake_library.freed_sessions == [2, 3]
    assert fake_library.freed_models == [1]


def test_inference_failure_frees_session(fake_library) -> None:
    model = TinyASRModel(Path("."), threads=2, beam=4)
    session = model.new_session()
    fake_library.fail = True
    with pytest.raises(RuntimeError, match="native failure"):
        session.decode(bytes(2), final=False)
    with pytest.raises(RuntimeError, match="closed"):
        session.decode(bytes(2), final=False)
    session.close()
    model.close()
    assert fake_library.freed_sessions == [2]
    assert fake_library.freed_models == [1]


def test_invalid_configuration() -> None:
    with pytest.raises(ValueError, match="positive"):
        TinyASRModel(Path("."), threads=0)


@pytest.mark.parametrize(("threads", "beam"), [(1, 1), (2, 4)])
def test_real_japanese_model(threads, beam) -> None:
    directory = os.environ.get("SINCRO_TINYASR_TEST_MODEL_DIR")
    if directory is None:
        pytest.skip("Fixed TinyASR native assets are required")
    fixture = (
        Path(__file__).resolve().parents[2]
        / "sincro-rtc/internal/rtcintegration/testdata/rtc-integration-input.wav"
    )
    with wave.open(str(fixture)) as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (
            1,
            2,
            16000,
        )
        pcm = audio.readframes(audio.getnframes())
    model = TinyASRModel(Path(directory), threads=threads, beam=beam)
    session = model.new_session()
    try:
        partials = [
            session.decode(pcm[offset : offset + 7168], final=False)
            for offset in range(0, len(pcm), 7168)
        ]
        assert any(partials)
        assert "おはよう" in session.decode(bytes(19200), final=True)
    finally:
        session.close()
    silent = model.new_session()
    try:
        assert silent.decode(bytes(32000), final=True) == ""
    finally:
        silent.close()
        model.close()
