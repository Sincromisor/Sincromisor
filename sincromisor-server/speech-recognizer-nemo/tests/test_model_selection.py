"""起動引数でモデル選択と辞書の復号設定の受け渡しを確認する。"""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import patch

import pytest
from pydantic import ValidationError
from speech_recognizer_nemo.models import SpeechRecognizerNemoProcessArgument as Args


def arguments(monkeypatch: pytest.MonkeyPatch) -> Args:
    monkeypatch.setattr("sys.argv", ["recognizer", "--public-bind-host", "localhost"])
    return Args.argparse()


@pytest.mark.parametrize("model", [None, "nemo", "parakeet"])
def test_selected_worker(monkeypatch: pytest.MonkeyPatch, model: str | None) -> None:
    if model is None:
        monkeypatch.delenv("SINCRO_RECOGNIZER_MODEL", raising=False)
    else:
        monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", model)
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_ENABLE", "true")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_BEAM_SIZE", "3")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_ENABLE", "true")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_BEAM_SIZE", "5")
    args = arguments(monkeypatch)
    assert args.model == (model or "parakeet")
    spec = spec_from_file_location(
        "process", Path(__file__).parents[1] / "SpeechRecognizerNemoProcess.py"
    )
    assert spec
    assert spec.loader
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet") as resolve,
        patch("speech_recognizer_nemo.parakeet_worker.ParakeetWorker") as parakeet,
        patch(
            "speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemoWorker"
        ) as nemo,
    ):
        worker = module.create_worker(args)
        assert worker is (nemo if model == "nemo" else parakeet).return_value
        if model != "nemo":
            _, _, bias, nbest = parakeet.call_args.args
            assert (bias.enabled, bias.beam_size, bias.strategy) == (
                True,
                3,
                "malsd_batch",
            )
            assert (nbest.enabled, nbest.beam_size, nbest.strategy) == (
                True,
                5,
                "malsd_batch",
            )
        assert resolve.call_count == (0 if model == "nemo" else 1)


def test_unknown_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", "unknown")
    with pytest.raises(ValidationError, match="parakeet"):
        arguments(monkeypatch)
