"""モデル不要の声色参照・起動検証と、実モデルの接続確認。"""

import logging
import os
import wave
from pathlib import Path
from unittest.mock import Mock

import numpy as np
import pytest
from sincro_models import SpeechTranslatorInitializeRequest
from speech_translator.engine import load_engine
from speech_translator.livoice_engine import (
    WRITE_THRESHOLDS,
    FixedReference,
    ModelValidationError,
    _preserve_root_logger,
    select_loudest_prompt_window,
    validate_model_dir,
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


@pytest.mark.model
def test_cuda_model() -> None:
    model_dir = os.environ.get("SINCRO_TRANSLATOR_MODEL_DIR")
    if not model_dir:
        pytest.skip("SINCRO_TRANSLATOR_MODEL_DIR is required")
    engine = load_engine("livoice", model_dir)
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
