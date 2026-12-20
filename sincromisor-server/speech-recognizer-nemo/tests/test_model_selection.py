"""起動引数でモデル選択と辞書の復号設定の受け渡しを確認する。"""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import patch

import pytest
from pydantic import ValidationError
from speech_recognizer_nemo.models import SpeechRecognizerNemoProcessArgument as Args
from speech_recognizer_nemo.partial_session import PartialRecognitionConfig


def arguments(monkeypatch: pytest.MonkeyPatch) -> Args:
    monkeypatch.setattr("sys.argv", ["recognizer", "--public-bind-host", "localhost"])
    return Args.argparse()


def load_process_module():
    spec = spec_from_file_location(
        "process", Path(__file__).parents[1] / "SpeechRecognizerNemoProcess.py"
    )
    assert spec
    assert spec.loader
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("model", [None, "nemo", "parakeet"])
@pytest.mark.parametrize("precision", [None, "bf16", "fp32"])
def test_selected_worker(
    monkeypatch: pytest.MonkeyPatch, model: str | None, precision: str | None
) -> None:
    if model is None:
        monkeypatch.delenv("SINCRO_RECOGNIZER_MODEL", raising=False)
    else:
        monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", model)
    if precision is None:
        monkeypatch.delenv("SINCRO_RECOGNIZER_PRECISION", raising=False)
    else:
        monkeypatch.setenv("SINCRO_RECOGNIZER_PRECISION", precision)
    monkeypatch.delenv("SINCRO_RECOGNIZER_PARTIAL_MODE", raising=False)
    monkeypatch.delenv("SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS", raising=False)
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_ENABLE", "true")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_CONTEXT_BIASING_BEAM_SIZE", "3")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_ENABLE", "true")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PROPER_NOUN_NBEST_BEAM_SIZE", "5")
    args = arguments(monkeypatch)
    expected_precision = precision or "bf16"
    assert args.model == (model or "parakeet")
    assert args.precision == expected_precision
    assert args.partial_mode == "throttled"
    assert args.partial_min_interval_ms == 600
    module = load_process_module()
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet") as resolve,
        patch("speech_recognizer_nemo.parakeet_worker.ParakeetWorker") as parakeet,
        patch(
            "speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemoWorker"
        ) as nemo,
        patch("speech_recognizer_cpu.worker.CPURecognizer") as cpu_recognizer,
    ):
        worker = module.create_worker(args)
        assert worker is (nemo if model == "nemo" else parakeet).return_value
        expected_partial = PartialRecognitionConfig(
            mode="throttled", min_interval_ms=600, create_cpu_session=None
        )
        if model != "nemo":
            _, _, bias, nbest = parakeet.call_args.args
            assert parakeet.call_args.kwargs == {
                "precision": expected_precision,
                "partial_config": expected_partial,
            }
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
        else:
            assert nemo.call_args.kwargs["precision"] == expected_precision
            assert nemo.call_args.kwargs["partial_config"] == expected_partial
        assert resolve.call_count == (0 if model == "nemo" else 1)
        assert cpu_recognizer.call_count == 0


def test_unknown_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", "unknown")
    with pytest.raises(ValidationError, match="parakeet"):
        arguments(monkeypatch)


@pytest.mark.parametrize("precision", ["", "fp16", "int4", "BF16", "INT8"])
def test_unknown_precision(monkeypatch: pytest.MonkeyPatch, precision: str) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PRECISION", precision)
    with pytest.raises(ValidationError, match="bf16"):
        arguments(monkeypatch)


def test_int8_precision_allowed_for_parakeet_and_rejected_for_nemo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", "parakeet")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PRECISION", "int8")
    args = arguments(monkeypatch)
    assert args.model == "parakeet"
    assert args.precision == "int8"

    monkeypatch.setenv("SINCRO_RECOGNIZER_MODEL", "nemo")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PRECISION", "int8")
    with pytest.raises(ValidationError, match="parakeet"):
        arguments(monkeypatch)


def test_precision_cli_overrides_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PRECISION", "bf16")
    monkeypatch.setattr(
        "sys.argv",
        ["recognizer", "--public-bind-host", "localhost", "--precision", "fp32"],
    )
    args = Args.argparse()
    assert args.precision == "fp32"


@pytest.mark.parametrize("partial_mode", ["throttled", "cpu", "gpu"])
def test_partial_mode_env_accepted(
    monkeypatch: pytest.MonkeyPatch, partial_mode: str
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", partial_mode)
    args = arguments(monkeypatch)
    assert args.partial_mode == partial_mode


@pytest.mark.parametrize("partial_mode", ["", "off", "CPU", "auto"])
def test_unknown_partial_mode_rejected(
    monkeypatch: pytest.MonkeyPatch, partial_mode: str
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", partial_mode)
    with pytest.raises(ValidationError, match="throttled"):
        arguments(monkeypatch)


@pytest.mark.parametrize("raw_interval", ["", "0", "-100", "abc", "1.5", "true"])
def test_invalid_partial_min_interval_ms_rejected(
    monkeypatch: pytest.MonkeyPatch, raw_interval: str
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS", raw_interval)
    with pytest.raises(ValidationError):
        arguments(monkeypatch)


@pytest.mark.parametrize("raw_seconds", ["0", "5", "300"])
def test_idle_offload_seconds_env_accepted(
    monkeypatch: pytest.MonkeyPatch, raw_seconds: str
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS", raw_seconds)
    args = arguments(monkeypatch)
    assert args.idle_offload_seconds == int(raw_seconds)


@pytest.mark.parametrize("raw_seconds", ["", "-1", "abc", "1.5", "false"])
def test_invalid_idle_offload_seconds_rejected(
    monkeypatch: pytest.MonkeyPatch, raw_seconds: str
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS", raw_seconds)
    with pytest.raises(ValidationError):
        arguments(monkeypatch)


def test_idle_offload_seconds_cli_overrides_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS", "300")
    monkeypatch.setattr(
        "sys.argv",
        [
            "recognizer",
            "--public-bind-host",
            "localhost",
            "--idle-offload-seconds",
            "0",
        ],
    )
    args = Args.argparse()
    assert args.idle_offload_seconds == 0


def test_partial_cli_overrides_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "throttled")
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS", "600")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_MODEL_DIR", "/env/kodama")
    monkeypatch.setattr(
        "sys.argv",
        [
            "recognizer",
            "--public-bind-host",
            "localhost",
            "--partial-mode",
            "cpu",
            "--partial-min-interval-ms",
            "900",
            "--cpu-model-dir",
            "/cli/kodama",
        ],
    )
    args = Args.argparse()
    assert args.partial_mode == "cpu"
    assert args.partial_min_interval_ms == 900
    assert args.cpu_model_dir == "/cli/kodama"


def test_cpu_partial_mode_loads_kodama_only_when_selected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "cpu")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_MODEL_DIR", "/custom/kodama")
    args = arguments(monkeypatch)
    module = load_process_module()
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet"),
        patch("speech_recognizer_nemo.parakeet_worker.ParakeetWorker") as parakeet,
        patch("speech_recognizer_cpu.worker.CPURecognizer") as cpu_recognizer,
    ):
        module.create_worker(args)
        assert cpu_recognizer.call_count == 1
        assert cpu_recognizer.call_args.args[0] == Path("/custom/kodama")
        partial_config = parakeet.call_args.kwargs["partial_config"]
        assert partial_config.mode == "cpu"
        assert (
            partial_config.create_cpu_session is cpu_recognizer.return_value.new_session
        )


def test_cpu_partial_mode_fails_fast_when_kodama_missing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "cpu")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_MODEL_DIR", str(tmp_path / "missing"))
    args = arguments(monkeypatch)
    module = load_process_module()
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet") as resolve,
        pytest.raises(ValueError, match="Kodama asset is missing or mismatched"),
    ):
        module.create_worker(args)
    assert resolve.call_count == 0
