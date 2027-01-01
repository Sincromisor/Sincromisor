"""配備設定が選んだ合成方式の起動引数・識別情報を検証する。"""

from argparse import ArgumentParser

import pytest
from pydantic import ValidationError
from voice_synthesizer.local_engine import IrodoriOptions


def test_irodori_options(monkeypatch):
    default = IrodoriOptions().engine()
    assert default.worker.command[1:] == (
        "fast-24k",
        "--threads",
        "2",
        "--precision",
        "int8",
        "--low-memory",
    )
    monkeypatch.setenv("SINCRO_IRODORI_LOW_MEMORY", "false")
    monkeypatch.setenv("SINCRO_IRODORI_CODEC_DECODER", "original")
    parser = ArgumentParser()
    IrodoriOptions.add_args(parser)
    options = IrodoriOptions.model_validate(
        vars(parser.parse_args(["--irodori-threads", "1"]))
    )
    other = options.engine()
    assert other.identity != default.identity
    assert other.worker.command[1:] == (
        "original",
        "--threads",
        "1",
        "--precision",
        "int8",
    )
    with pytest.raises(ValidationError):
        IrodoriOptions.model_validate({"irodori_model": "unknown"})
