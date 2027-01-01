"""CPU版のTinyASRの既定値・環境変数・CLI設定を検証する。"""

import sys

import pytest
from pydantic import ValidationError
from speech_recognizer_cpu.settings import CPUSettings


def test_cpu_settings_defaults(monkeypatch) -> None:
    for name in ("MODEL_DIR", "THREADS", "BEAM_SIZE"):
        monkeypatch.delenv(f"SINCRO_CPU_RECOGNIZER_{name}", raising=False)
    monkeypatch.setattr(sys, "argv", ["cpu"])
    settings = CPUSettings.argparse()
    assert str(settings.model_directory) == "/opt/sincromisor/models/tinyasr"
    assert (settings.threads, settings.beam_size) == (1, 1)


def test_cpu_settings_overrides(monkeypatch) -> None:
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_THREADS", "2")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_BEAM_SIZE", "4")
    monkeypatch.setattr(sys, "argv", ["cpu", "--threads", "3"])
    settings = CPUSettings.argparse()
    assert (settings.threads, settings.beam_size) == (3, 4)
    for invalid in ("0", "-1", "1.0", "true", "4294967296"):
        monkeypatch.setattr(sys, "argv", ["cpu", "--beam-size", invalid])
        with pytest.raises(ValidationError):
            CPUSettings.argparse()
