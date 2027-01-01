"""起動引数で推論精度・暫定処理・辞書の復号設定の受け渡しを確認する。"""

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


@pytest.mark.parametrize("precision", [None, "bf16", "fp32", "int8"])
def test_selected_worker(
    monkeypatch: pytest.MonkeyPatch, precision: str | None
) -> None:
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
    assert args.precision == expected_precision
    assert args.partial_mode == "throttled"
    assert args.partial_min_interval_ms == 600
    assert (args.cpu_threads, args.cpu_beam_size) == (1, 1)
    module = load_process_module()
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet") as resolve,
        patch("speech_recognizer_nemo.parakeet_worker.ParakeetWorker") as parakeet,
        patch("speech_recognizer_cpu.worker.TinyASRRecognizer") as cpu_recognizer,
    ):
        worker = module.create_worker(args)
        assert worker is parakeet.return_value
        expected_partial = PartialRecognitionConfig(
            mode="throttled", min_interval_ms=600, create_cpu_session=None
        )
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
        assert resolve.call_count == 1
        assert cpu_recognizer.call_count == 0


@pytest.mark.parametrize("precision", ["", "fp16", "int4", "BF16", "INT8"])
def test_unknown_precision(monkeypatch: pytest.MonkeyPatch, precision: str) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PRECISION", precision)
    with pytest.raises(ValidationError, match="bf16"):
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
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_MODEL_DIR", "/env/tinyasr")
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
            "/cli/tinyasr",
        ],
    )
    args = Args.argparse()
    assert args.partial_mode == "cpu"
    assert args.partial_min_interval_ms == 900
    assert args.cpu_model_dir == "/cli/tinyasr"


def test_cpu_partial_mode_loads_tinyasr_only_when_selected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "cpu")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_MODEL_DIR", "/custom/tinyasr")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_THREADS", "2")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_BEAM_SIZE", "4")
    args = arguments(monkeypatch)
    module = load_process_module()
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet"),
        patch("speech_recognizer_nemo.parakeet_worker.ParakeetWorker") as parakeet,
        patch("speech_recognizer_cpu.worker.TinyASRRecognizer") as cpu_recognizer,
    ):
        module.create_worker(args)
        assert cpu_recognizer.call_count == 1
        assert cpu_recognizer.call_args.args[0] == Path("/custom/tinyasr")
        assert cpu_recognizer.call_args.kwargs == {"threads": 2, "beam": 4}
        partial_config = parakeet.call_args.kwargs["partial_config"]
        assert partial_config.mode == "cpu"
        assert (
            partial_config.create_cpu_session is cpu_recognizer.return_value.new_session
        )
        partial_config.close()
        cpu_recognizer.return_value.close.assert_called_once()


def test_cpu_partial_mode_fails_fast_when_tinyasr_missing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "cpu")
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_MODEL_DIR", str(tmp_path / "missing"))
    args = arguments(monkeypatch)
    module = load_process_module()
    with (
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet") as resolve,
        pytest.raises(ValueError, match="TinyASR asset is missing or mismatched"),
    ):
        module.create_worker(args)
    assert resolve.call_count == 0


def test_gpu_partial_mode_does_not_load_tinyasr(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "gpu")
    module = load_process_module()
    with (
        patch("speech_recognizer_cpu.worker.TinyASRRecognizer") as cpu_recognizer,
        patch("speech_recognizer_nemo.parakeet_asset.resolve_parakeet"),
        patch("speech_recognizer_nemo.parakeet_worker.ParakeetWorker") as parakeet,
    ):
        module.create_worker(arguments(monkeypatch))
        config = parakeet.call_args.kwargs["partial_config"]
        assert config.mode == "gpu"
        assert config.create_cpu_session is None
        cpu_recognizer.assert_not_called()


def test_cpu_model_is_released_if_gpu_startup_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SINCRO_RECOGNIZER_PARTIAL_MODE", "cpu")
    module = load_process_module()
    with (
        patch(
            "speech_recognizer_nemo.parakeet_asset.resolve_parakeet",
            side_effect=RuntimeError("GPU initialization failed"),
        ),
        patch("speech_recognizer_cpu.worker.TinyASRRecognizer") as cpu_recognizer,
        pytest.raises(RuntimeError, match="GPU initialization failed"),
    ):
        module.create_worker(arguments(monkeypatch))
    cpu_recognizer.return_value.close.assert_called_once()


@pytest.mark.parametrize("value", ["0", "-1", "1.0", "true", "4294967296"])
def test_cpu_threads_reject_invalid_settings(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("SINCRO_CPU_RECOGNIZER_THREADS", value)
    with pytest.raises(ValidationError):
        arguments(monkeypatch)
