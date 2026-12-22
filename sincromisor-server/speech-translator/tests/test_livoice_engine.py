"""モデル不要の声色参照・起動検証と、実モデルの接続確認。"""

import builtins
import importlib
import logging
import os
import sys
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from pydantic import ValidationError
from sincro_models import SpeechTranslatorInitializeRequest
from speech_translator.engine import load_engine
from speech_translator.fake_engine import FakeEngine
from speech_translator.livoice_engine import (
    INT4_GROUP_SIZE,
    QUANTIZATION_MODES,
    WRITE_THRESHOLDS,
    FixedReference,
    ModelValidationError,
    _preserve_root_logger,
    select_loudest_prompt_window,
    validate_model_dir,
    validate_quantization,
)
from speech_translator.livoice_quantization import (
    QuantizationSpec,
    QuantizeOptions,
    build_quantization_spec,
    collect_quantization_targets,
    move_and_quantize_model,
)
from speech_translator.models.process_argument import (
    QuantizationMode,
    SpeechTranslatorProcessArgument,
)


@pytest.mark.parametrize("start", [0, 32000, 64000])
def test_loudest_window(start: int) -> None:
    samples = np.zeros(96000, dtype=np.float32)
    samples[start : start + 32000] = 0.5
    assert np.array_equal(
        select_loudest_prompt_window(samples), samples[start : start + 32000]
    )


def test_short_window() -> None:
    samples = np.arange(16000, dtype=np.float32)
    assert select_loudest_prompt_window(samples) is samples


def test_fixed_reference() -> None:
    samples = np.zeros(96000, dtype=np.float32)
    samples[32000:64000] = 0.5
    speaker = Mock(return_value=np.ones(192, dtype=np.float32))
    tokens, mel = np.arange(50), object()
    prompter = Mock(return_value=(tokens, mel))
    reference = FixedReference(samples, speaker, prompter)
    assert speaker.call_count == prompter.call_count == 1
    assert speaker.call_args.args[0] is samples
    assert np.array_equal(prompter.call_args.args[0], samples[32000:64000])
    current = reference.for_write()
    assert current.tokens is tokens
    assert current.mel is mel
    reference.advance(np.ones(16000, dtype=np.float32))
    reference.audio = np.empty(0, dtype=np.float32)
    assert reference.for_write() is current
    assert reference.consumed == 16000
    assert reference.updates == 1
    assert speaker.call_count == prompter.call_count == 1


def test_model_not_found(tmp_path: Path) -> None:
    with pytest.raises(ModelValidationError) as error:
        validate_model_dir(tmp_path)
    assert error.value.error_code == "model_not_found"


@pytest.mark.parametrize(
    "config",
    ["{", "[]", '{"talker_cond_positions":"audio"}', '{"talker_cond_positions":false}'],
)
def test_invalid_config(tmp_path: Path, config: str) -> None:
    (tmp_path / "config.json").write_text(config)
    with pytest.raises(ModelValidationError) as error:
        validate_model_dir(tmp_path)
    assert error.value.error_code == "invalid_config"


@pytest.mark.parametrize("missing", ["campplus.onnx", "speech_tokenizer_v3.onnx"])
def test_invalid_model(tmp_path: Path, missing: str) -> None:
    (tmp_path / "config.json").write_text("{}")
    decoder = tmp_path / "speech_decoder"
    decoder.mkdir()
    for name in {"campplus.onnx", "speech_tokenizer_v3.onnx"} - {missing}:
        (decoder / name).touch()
    with pytest.raises(ModelValidationError) as error:
        validate_model_dir(tmp_path)
    assert error.value.error_code == "invalid_model"


@pytest.mark.parametrize(
    "config",
    ["{}", '{"talker_cond_positions":null}', '{"talker_cond_positions":"answer"}'],
)
def test_valid_model(tmp_path: Path, config: str) -> None:
    (tmp_path / "config.json").write_text(config)
    decoder = tmp_path / "speech_decoder"
    decoder.mkdir()
    for name in ("campplus.onnx", "speech_tokenizer_v3.onnx"):
        (decoder / name).touch()
    assert validate_model_dir(tmp_path) == tmp_path


def test_write_thresholds() -> None:
    assert WRITE_THRESHOLDS == {"ja2en": 0.2, "en2ja": 0.2, "ja2ja": 0.2, "en2en": 0.2}


def test_no_fake_fallback(tmp_path: Path) -> None:
    for directory in (None, str(tmp_path)):
        with pytest.raises(ModelValidationError) as error:
            load_engine("livoice", directory)
        assert error.value.error_code == "model_not_found"


def test_root_logger_protected() -> None:
    root = logging.getLogger()
    level, handlers = root.level, root.handlers.copy()
    with _preserve_root_logger():
        root.setLevel(logging.DEBUG)
        root.addHandler(logging.NullHandler())
    assert root.level == level
    assert root.handlers == handlers


@pytest.mark.parametrize("mode", QUANTIZATION_MODES)
def test_process_argument_quantization_cli_and_env(
    monkeypatch: pytest.MonkeyPatch, mode: QuantizationMode
) -> None:
    monkeypatch.setattr(sys, "argv", ["SpeechTranslatorProcess.py"])
    monkeypatch.delenv("SINCRO_TRANSLATOR_QUANTIZATION", raising=False)
    assert SpeechTranslatorProcessArgument.argparse().quantization == "bf16"

    monkeypatch.setenv("SINCRO_TRANSLATOR_QUANTIZATION", mode)
    assert SpeechTranslatorProcessArgument.argparse().quantization == mode

    monkeypatch.delenv("SINCRO_TRANSLATOR_QUANTIZATION", raising=False)
    monkeypatch.setattr(
        sys, "argv", ["SpeechTranslatorProcess.py", "--quantization", mode]
    )
    assert SpeechTranslatorProcessArgument.argparse().quantization == mode


@pytest.mark.parametrize("invalid", ["fp8", "int8", "all-int8", ""])
def test_process_argument_rejects_invalid_quantization(
    monkeypatch: pytest.MonkeyPatch, invalid: str
) -> None:
    monkeypatch.setattr(
        sys, "argv", ["SpeechTranslatorProcess.py", "--quantization", invalid]
    )
    with pytest.raises(ValidationError):
        SpeechTranslatorProcessArgument.argparse()
    with pytest.raises(ValueError, match="Unsupported quantization mode"):
        validate_quantization(invalid)


def test_fake_engine_ignores_quantization_without_cuda_imports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_import = builtins.__import__
    real_import_module = importlib.import_module

    def guard_import(name: str, *args: object, **kwargs: object) -> object:
        if name.startswith(("torch", "torchao")):
            raise AssertionError(f"Unexpected import for fake engine: {name}")
        return real_import(name, *args, **kwargs)

    def guard_import_module(name: str, package: str | None = None) -> object:
        if name.startswith(("torch", "torchao")):
            raise AssertionError(f"Unexpected import_module for fake engine: {name}")
        return real_import_module(name, package)

    monkeypatch.setattr(builtins, "__import__", guard_import)
    monkeypatch.setattr(importlib, "import_module", guard_import_module)
    engine = load_engine("fake", quantization="int4")
    assert isinstance(engine, FakeEngine)


def test_quantization_spec_requires_torchao_without_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert build_quantization_spec("bf16") is None

    def missing_torchao(name: str) -> object:
        if name.startswith("torchao"):
            raise ModuleNotFoundError("No module named 'torchao'")
        raise AssertionError(f"Unexpected import: {name}")

    monkeypatch.setattr(
        "speech_translator.livoice_quantization.importlib.import_module",
        missing_torchao,
    )
    with pytest.raises(RuntimeError, match="requires torchao"):
        build_quantization_spec("thinker-int4")


class _FakeLinear:
    def __init__(self, out_features: int, in_features: int, name: str) -> None:
        self.out_features = out_features
        self.in_features = in_features
        self.name = name
        self.device: str | None = None
        self.quantized = False

    def to(self, device: str) -> _FakeLinear:
        self.device = device
        return self


class _FakeBlock:
    def __init__(self, name: str, linears: list[_FakeLinear]) -> None:
        self.name = name
        self.linears = linears
        self.device: str | None = None

    def to(self, device: str) -> _FakeBlock:
        self.device = device
        for linear in self.linears:
            linear.to(device)
        return self


class _FakeModel:
    def __init__(self) -> None:
        self.device: str | None = None
        self.lm_head = _FakeLinear(248320, 2560, "lm_head")
        self.thinker_layers = [
            _FakeBlock(
                "thinker.0",
                [
                    _FakeLinear(2560, 2560, "q_proj"),
                    _FakeLinear(32, 2560, "in_proj_a"),
                ],
            )
        ]
        self.thinker_model = SimpleNamespace(
            model=SimpleNamespace(layers=self.thinker_layers),
            lm_head=self.lm_head,
        )
        self.audio_encoder = SimpleNamespace(
            encoder=SimpleNamespace(
                layers=[
                    _FakeBlock("audio.0", [_FakeLinear(1280, 2048, "audio_proj_0")])
                ]
            ),
            adapter=_FakeBlock("adapter", [_FakeLinear(3072, 5120, "linear_1")]),
        )
        self.audio_proj = _FakeBlock("audio_proj", [_FakeLinear(2560, 3072, "mlp.0")])
        self.talker = SimpleNamespace(
            decoder=SimpleNamespace(
                layers=[_FakeBlock("talker.0", [_FakeLinear(1024, 1024, "q_proj")])]
            ),
            thinker_proj=_FakeBlock("thinker_proj", [_FakeLinear(1024, 2560, "up")]),
            fusion=_FakeBlock("fusion", [_FakeLinear(1024, 2048, "proj")]),
            text_proj=_FakeLinear(1024, 2560, "text_proj"),
            llm_decoder=_FakeLinear(6565, 1024, "llm_decoder"),
        )

    def to(self, device: str) -> _FakeModel:
        self.device = device
        return self


def _fake_quantize(module: object, _config: object, *, filter_fn: object) -> None:
    assert callable(filter_fn)
    if isinstance(module, _FakeLinear):
        if filter_fn(module, ""):
            module.quantized = True
    elif isinstance(module, _FakeBlock):
        for linear in module.linears:
            if filter_fn(linear, linear.name):
                linear.quantized = True


def test_quantization_targets_and_alignment() -> None:
    model = _FakeModel()
    assert [m for _n, m in collect_quantization_targets(model, "thinker")] == (
        model.thinker_layers
    )
    all_targets = [m for _n, m in collect_quantization_targets(model, "all")]
    assert model.lm_head not in all_targets
    assert model.talker.llm_decoder in all_targets

    sync = Mock()
    count_bf16 = move_and_quantize_model(
        model,
        "cuda:0",
        "bf16",
        QuantizeOptions(linear_type=_FakeLinear, sync_and_clear=sync),
    )
    assert count_bf16 == 0
    assert model.device == "cuda:0"
    assert sync.call_count == 1

    model_int8 = _FakeModel()
    count_int8 = move_and_quantize_model(
        model_int8,
        "cuda:0",
        "thinker-int8",
        QuantizeOptions(
            linear_type=_FakeLinear,
            sync_and_clear=Mock(),
            spec=QuantizationSpec("thinker", object(), 1),
            quantize_fn=_fake_quantize,
        ),
    )
    assert count_int8 == 2
    assert all(lin.quantized for lin in model_int8.thinker_layers[0].linears)
    assert not model_int8.lm_head.quantized
    assert not model_int8.talker.text_proj.quantized

    model_thinker = _FakeModel()
    count_thinker = move_and_quantize_model(
        model_thinker,
        "cuda:0",
        "thinker-int4",
        QuantizeOptions(
            linear_type=_FakeLinear,
            sync_and_clear=Mock(),
            spec=QuantizationSpec("thinker", object(), INT4_GROUP_SIZE),
            quantize_fn=_fake_quantize,
        ),
    )
    assert count_thinker == 2
    assert all(lin.quantized for lin in model_thinker.thinker_layers[0].linears)
    assert not model_thinker.lm_head.quantized
    assert not model_thinker.talker.text_proj.quantized

    model_all = _FakeModel()
    count_all = move_and_quantize_model(
        model_all,
        "cuda:0",
        "int4",
        QuantizeOptions(
            linear_type=_FakeLinear,
            sync_and_clear=Mock(),
            spec=QuantizationSpec("all", object(), INT4_GROUP_SIZE),
            quantize_fn=_fake_quantize,
        ),
    )
    # 整列する 9 層が量子化され、out_features=6565 の llm_decoder のみ除外される。
    assert count_all == 9
    assert model_all.talker.text_proj.quantized
    assert not model_all.talker.llm_decoder.quantized
    assert not model_all.lm_head.quantized


def test_quantization_rejects_unexpected_unaligned_and_missing_modules() -> None:
    model = _FakeModel()
    model.thinker_layers[0].linears = [_FakeLinear(10, 10, "unaligned")]
    with pytest.raises(RuntimeError, match="Unexpected unaligned linear layer"):
        move_and_quantize_model(
            model,
            "cuda:0",
            "thinker-int4",
            QuantizeOptions(
                linear_type=_FakeLinear,
                sync_and_clear=Mock(),
                spec=QuantizationSpec("thinker", object(), INT4_GROUP_SIZE),
                quantize_fn=_fake_quantize,
            ),
        )

    incomplete = _FakeModel()
    incomplete.talker.fusion = None
    with pytest.raises(RuntimeError, match="missing talker.fusion"):
        collect_quantization_targets(incomplete, "all")


@pytest.mark.model
def test_cuda_model() -> None:
    model_dir = os.environ.get("SINCRO_TRANSLATOR_MODEL_DIR")
    if not model_dir:
        pytest.skip("SINCRO_TRANSLATOR_MODEL_DIR is required")
    quantization = validate_quantization(
        os.environ.get("SINCRO_TRANSLATOR_QUANTIZATION", "bf16")
    )
    engine = load_engine("livoice", model_dir, quantization=quantization)
    # 既存の16kHz音声を両方向の推論経路と固定声色抽出に使う。
    fixture = (
        Path(__file__).resolve().parents[2]
        / "sincro-rtc/internal/rtcintegration/testdata/rtc-integration-input.wav"
    )
    with wave.open(str(fixture), "rb") as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
            16000,
            1,
            2,
        )
        pcm = wav.readframes(wav.getnframes())
    for direction in ("ja2en", "en2ja"):
        for fixed in (False, True):
            session = engine.open(
                SpeechTranslatorInitializeRequest(
                    session_id=f"{direction}-{fixed}",
                    direction=direction,
                    voice_sample=pcm if fixed else None,
                    voice_sample_sampling_rate=16000 if fixed else None,
                )
            )
            try:
                output = [
                    session.step(pcm[offset : offset + 3200])
                    for offset in range(0, len(pcm), 3200)
                ]
                output.append(session.finish())
                assert output[-1].text
                assert sum(len(item.audio_pcm) for item in output) > 0
                assert all(len(item.audio_pcm) % 2 == 0 for item in output)
            finally:
                session.close()
