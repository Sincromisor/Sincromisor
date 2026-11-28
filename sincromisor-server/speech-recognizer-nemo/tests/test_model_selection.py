"""起動引数で既定のモデルと未対応設定の拒否を確認する。"""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import patch

import pytest
from pydantic import ValidationError
from speech_recognizer_nemo.models import SpeechRecognizerNemoProcessArgument as Args


def arguments(monkeypatch: pytest.MonkeyPatch) -> Args:
    monkeypatch.setattr("sys.argv", ["recognizer", "--public-bind-host", "localhost"])
    return Args.argparse()


def test_default_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SINCRO_RECOGNIZER_MODEL", raising=False)
    args = arguments(monkeypatch)
    assert args.model == "nemo"
    spec = spec_from_file_location(
        "process", Path(__file__).parents[1] / "SpeechRecognizerNemoProcess.py"
    )
    assert spec
    assert spec.loader
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    with patch(
        "speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemoWorker"
    ) as worker:
        assert module.create_worker(args) is worker.return_value


@pytest.mark.parametrize("option", ["CONTEXT_BIASING", "NBEST"])
def test_unsupported_dictionary_option(
    monkeypatch: pytest.MonkeyPatch, option: str
) -> None:
    key = f"SINCRO_RECOGNIZER_PROPER_NOUN_{option}_ENABLE"
    monkeypatch.setenv(key, "true")
    monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", "parakeet")
    with pytest.raises(ValidationError, match=key):
        arguments(monkeypatch)


def test_unknown_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", "unknown")
    with pytest.raises(ValidationError, match="parakeet"):
        arguments(monkeypatch)
