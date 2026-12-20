"""推論精度の検証・層別変換・CTC退避・確定後CUDAキャッシュ回収を確認する。"""

from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from typing import Self
from unittest.mock import Mock

import numpy as np
import pytest
import torch
from omegaconf import OmegaConf
from sincro_models import SpeechExtractorResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from speech_recognizer_nemo.confirmed_recognition import (
    CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES,
    CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
)
from speech_recognizer_nemo.nemo_decoder import (
    apply_decoder_precision,
    quantize_encoder_int8_layerwise,
    require_cuda_bf16,
    validate_precision,
)
from speech_recognizer_nemo.parakeet_worker import ParakeetDecoder, ParakeetWorker
from speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemo import (
    SpeechRecognizerNemo,
)


class _RecordingChild:
    """`to()` 呼び出しの引数だけを記録する擬似サブモジュール。"""

    def __init__(self, device: torch.device | None = None) -> None:
        self.calls: list[dict[str, object]] = []
        self._device = device or torch.device("cpu")

    def to(self, **kwargs: object) -> Self:
        self.calls.append(kwargs)
        device = kwargs.get("device")
        if isinstance(device, torch.device):
            self._device = device
        return self

    def parameters(self):
        return iter([SimpleNamespace(device=self._device)])


class _HybridDummyModel:
    """Parakeet相当の子モジュール構成を持つ擬似モデル。"""

    def __init__(self) -> None:
        self.preprocessor = _RecordingChild()
        self.encoder = _RecordingChild()
        self.decoder = _RecordingChild()
        self.joint = _RecordingChild()
        self.ctc_decoder = _RecordingChild()
        self.ctc_loss = _RecordingChild()
        self.ctc_wer = _RecordingChild()
        self.spec_augmentation = _RecordingChild()
        self.cfg = SimpleNamespace(
            decoding=OmegaConf.create({"strategy": "greedy_batch", "beam": {}})
        )
        self.cur_decoder = "rnnt"
        self.decoding = SimpleNamespace(durations=[0, 1, 2, 3, 4])

    def eval(self) -> Self:
        return self

    def named_children(self):
        return [
            ("preprocessor", self.preprocessor),
            ("encoder", self.encoder),
            ("decoder", self.decoder),
            ("joint", self.joint),
            ("ctc_decoder", self.ctc_decoder),
            ("ctc_loss", self.ctc_loss),
            ("ctc_wer", self.ctc_wer),
            ("spec_augmentation", self.spec_augmentation),
        ]

    def parameters(self):
        return self.encoder.parameters()

    def change_decoding_strategy(self, config, *, verbose: bool) -> None:
        self.cfg.decoding = config


def test_validate_precision_accepts_and_rejects() -> None:
    assert validate_precision("bf16") == "bf16"
    assert validate_precision("fp32") == "fp32"
    assert validate_precision("int8") == "int8"
    with pytest.raises(ValueError, match="Unsupported recognizer precision"):
        validate_precision("fp16")


def test_quantize_encoder_int8_layerwise_moves_each_layer_before_quantizing() -> None:
    events: list[str] = []

    class _FakeLinear:
        pass

    class _FakeLayer:
        def __init__(self, name: str, submods: list[object]) -> None:
            self.name = name
            self.submods = submods

        def to(self, **kwargs: object) -> Self:
            events.append(f"to:{self.name}:{kwargs['device']}:{kwargs['dtype']}")
            return self

    class _FakeEncoder:
        def __init__(self) -> None:
            self.pre_encode = _FakeLayer("pre_encode", [_FakeLinear()])
            self.layers = [
                _FakeLayer("layer0", [_FakeLinear(), object()]),
                _FakeLayer("layer1", [_FakeLinear(), _FakeLinear()]),
            ]

        def named_children(self):
            return [("pre_encode", self.pre_encode), ("layers", self.layers)]

    def fake_quantize(mod: object, _cfg: object, *, filter_fn) -> None:
        assert isinstance(mod, _FakeLayer)
        matched = sum(1 for sub in mod.submods if filter_fn(sub, "linear"))
        events.append(f"quantize:{mod.name}:{matched}")

    count = quantize_encoder_int8_layerwise(
        _FakeEncoder(),
        device=torch.device("cuda:0"),
        linear_type=_FakeLinear,
        quantize_fn=fake_quantize,
        config=object(),
    )
    assert count == 4
    assert events == [
        "to:pre_encode:cuda:0:torch.bfloat16",
        "quantize:pre_encode:1",
        "to:layer0:cuda:0:torch.bfloat16",
        "quantize:layer0:1",
        "to:layer1:cuda:0:torch.bfloat16",
        "quantize:layer1:2",
    ]


def test_quantize_encoder_int8_requires_torchao_without_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def missing_torchao(name: str):
        raise ModuleNotFoundError(name)

    monkeypatch.setattr(
        "speech_recognizer_nemo.nemo_precision.importlib.import_module",
        missing_torchao,
    )
    with pytest.raises(RuntimeError, match="requires torchao"):
        quantize_encoder_int8_layerwise(object(), device=torch.device("cuda:0"))


def test_apply_decoder_precision_int8_and_already_quantized_restore(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = _HybridDummyModel()
    quant_mock = Mock(return_value=10)
    empty_cache = Mock()
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(
        torch.cuda, "is_bf16_supported", lambda including_emulation=False: True
    )
    monkeypatch.setattr(torch.cuda, "empty_cache", empty_cache)
    monkeypatch.setattr(
        "speech_recognizer_nemo.nemo_precision.quantize_encoder_int8_layerwise",
        quant_mock,
    )

    cuda_dev = torch.device("cuda:0")
    apply_decoder_precision(
        model,  # ty: ignore[invalid-argument-type]  # reason: 擬似モデルで層単位量子化経路を確認する。
        "int8",
        device=cuda_dev,
        offload_ctc=True,
    )
    quant_mock.assert_called_once_with(model.encoder, device=cuda_dev)
    assert model.preprocessor.calls == [{"device": cuda_dev, "dtype": torch.float32}]
    assert model.decoder.calls == [{"device": cuda_dev, "dtype": torch.bfloat16}]
    assert model.joint.calls == [{"device": cuda_dev, "dtype": torch.bfloat16}]
    assert model.ctc_decoder.calls == [{"device": torch.device("cpu")}]

    # 退避からの復帰時（already_quantized=True）は再量子化せずデバイス移動だけ行う
    quant_mock.reset_mock()
    apply_decoder_precision(
        model,  # ty: ignore[invalid-argument-type]  # reason: 擬似モデルで復帰時の再量子化回避を確認する。
        "int8",
        device=cuda_dev,
        offload_ctc=True,
        clear_cache=False,
        already_quantized=True,
    )
    quant_mock.assert_not_called()
    assert model.encoder.calls == [{"device": cuda_dev}]


def test_quantize_encoder_int8_rejects_zero_matched_layers() -> None:
    class _EmptyEncoder:
        def named_children(self):
            return []

        def to(self, **_kwargs: object) -> Self:
            return self

    def fake_quantize(_mod: object, _cfg: object, *, filter_fn) -> None:
        assert filter_fn(object(), "non_linear") is False

    with pytest.raises(RuntimeError, match="matched zero linear layers"):
        quantize_encoder_int8_layerwise(
            _EmptyEncoder(),
            device=torch.device("cuda:0"),
            quantize_fn=fake_quantize,
            config=object(),
        )


def test_reazonspeech_rejects_int8_precision() -> None:
    with pytest.raises(ValueError, match="does not support precision 'int8'"):
        SpeechRecognizerNemo(precision="int8")


def test_require_cuda_bf16_rejects_without_cuda_or_native_bf16(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    with pytest.raises(RuntimeError, match="native bfloat16"):
        require_cuda_bf16()

    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(
        torch.cuda, "is_bf16_supported", lambda including_emulation=False: False
    )
    with pytest.raises(RuntimeError, match="native bfloat16"):
        require_cuda_bf16()


def test_apply_decoder_precision_bf16_keeps_preprocessor_fp32_and_offloads_ctc(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = _HybridDummyModel()
    empty_cache = Mock()
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(
        torch.cuda, "is_bf16_supported", lambda including_emulation=False: True
    )
    monkeypatch.setattr(torch.cuda, "empty_cache", empty_cache)

    cuda_dev = torch.device("cuda:0")
    apply_decoder_precision(
        model,  # ty: ignore[invalid-argument-type]  # reason: モデル不要の単体テストで子モジュール変換だけを検証する / 解消条件: なし
        "bf16",
        device=cuda_dev,
        offload_ctc=True,
    )

    assert model.preprocessor.calls == [{"device": cuda_dev, "dtype": torch.float32}]
    assert model.encoder.calls == [{"device": cuda_dev, "dtype": torch.bfloat16}]
    assert model.decoder.calls == [{"device": cuda_dev, "dtype": torch.bfloat16}]
    assert model.joint.calls == [{"device": cuda_dev, "dtype": torch.bfloat16}]
    assert model.ctc_decoder.calls == [{"device": torch.device("cpu")}]
    assert model.ctc_loss.calls == [{"device": torch.device("cpu")}]
    assert model.ctc_wer.calls == [{"device": torch.device("cpu")}]
    assert model.spec_augmentation.calls == [{"device": cuda_dev}]
    empty_cache.assert_called_once()


def test_parakeet_decoder_fails_fast_before_load_when_bf16_unsupported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    restore_mock = Mock()
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(
        torch.cuda, "is_bf16_supported", lambda including_emulation=False: False
    )
    monkeypatch.setattr(
        "speech_recognizer_nemo.parakeet_worker.EncDecHybridRNNTCTCBPEModel.restore_from",
        restore_mock,
    )
    with pytest.raises(RuntimeError, match="native bfloat16"):
        ParakeetDecoder(Path("unused"), precision="bf16")
    restore_mock.assert_not_called()


def test_reazonspeech_fails_fast_before_load_when_bf16_unsupported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    load_mock = Mock()
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    module = import_module(
        "speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemo"
    )
    monkeypatch.setattr(module, "load_model", load_mock)
    with pytest.raises(RuntimeError, match="native bfloat16"):
        SpeechRecognizerNemo(precision="bf16")
    load_mock.assert_not_called()


def test_reazonspeech_loads_on_cpu_then_applies_precision(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = _HybridDummyModel()
    load_calls: list[object] = []

    def fake_load_model(device=None):
        load_calls.append(device)
        return model

    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(
        torch.cuda, "is_bf16_supported", lambda including_emulation=False: True
    )
    monkeypatch.setattr(torch.cuda, "empty_cache", lambda: None)
    module = import_module(
        "speech_recognizer_nemo.SpeechRecognizerNemo.SpeechRecognizerNemo"
    )
    monkeypatch.setattr(module, "load_model", fake_load_model)
    recognizer = SpeechRecognizerNemo(precision="bf16")
    assert load_calls == ["cpu"]
    assert recognizer.precision == "bf16"
    assert model.encoder.calls == [
        {"device": torch.device("cuda:0"), "dtype": torch.bfloat16}
    ]
    assert model.preprocessor.calls == [
        {"device": torch.device("cuda:0"), "dtype": torch.float32}
    ]


class _CacheTestDecoder:
    """キャッシュ回収条件の確認用に、符号化と再デコード呼び出しを模擬する。"""

    def __init__(self, *, fail_redecode: bool = False) -> None:
        self.fail_redecode = fail_redecode

    def encode(self, audio: np.ndarray) -> tuple[torch.Tensor, torch.Tensor]:
        return torch.zeros(1), torch.tensor([len(audio)])

    def decode_with_score(
        self, encoded: tuple[torch.Tensor, torch.Tensor]
    ) -> list[tuple[str, float]]:
        return [("たぶんねです", -1.0)]

    def decode_candidates(
        self,
        encoded: tuple[torch.Tensor, torch.Tensor],
        override: object = None,
    ) -> list[tuple[str, float]]:
        if self.fail_redecode:
            raise RuntimeError("redecode failed")
        return [("タブンネです", -2.0)]


def _build_cache_worker(
    monkeypatch: pytest.MonkeyPatch,
    *,
    bias: bool,
    nbest: bool = False,
    fail_redecode: bool = False,
) -> ParakeetWorker:
    decoder = _CacheTestDecoder(fail_redecode=fail_redecode)
    monkeypatch.setattr(
        "speech_recognizer_nemo.parakeet_worker.ParakeetDecoder",
        lambda *_args, **_kwargs: decoder,
    )
    dictionary = ProperNounDictionary.load_from_csv(
        Path(__file__).parent / "fixtures/proper_nouns.csv"
    )
    return ParakeetWorker(
        Path("unused"),
        dictionary,
        ProperNounContextBiasingConfig(bias, 3),
        ProperNounNbestRerankingConfig(nbest, 4, "malsd_batch"),
    )


@pytest.mark.parametrize(
    (
        "confirmed",
        "samples",
        "bias",
        "nbest",
        "fail_redecode",
        "cuda_available",
        "unused_bytes",
        "should_clear",
    ),
    [
        # 暫定発話は長尺でも回収しない
        (
            False,
            CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES,
            False,
            False,
            False,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            False,
        ),
        # 通常の短い確定発話（再デコードなし）は回収しない
        (
            True,
            16000 * 3,
            False,
            False,
            False,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            False,
        ),
        # 長い確定発話でも未使用予約メモリがしきい値未満なら回収しない
        (
            True,
            CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES,
            False,
            False,
            False,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES - 1,
            False,
        ),
        # 長い確定発話でもCUDA未使用環境では回収しない
        (
            True,
            CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES,
            False,
            False,
            False,
            False,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            False,
        ),
        # 長い確定発話かつ未使用予約メモリがしきい値以上なら回収する
        (
            True,
            CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES,
            False,
            False,
            False,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            True,
        ),
        # 短い確定発話でも文脈補強を実行した場合は回収する
        (
            True,
            16000,
            True,
            False,
            False,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            True,
        ),
        # 短い確定発話でもN-bestのみを実行した場合は回収する
        (
            True,
            16000,
            False,
            True,
            False,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            True,
        ),
        # 再デコード失敗時も回収する
        (
            True,
            16000,
            True,
            False,
            True,
            True,
            CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
            True,
        ),
    ],
)
def test_cuda_cache_clear_conditions(
    monkeypatch: pytest.MonkeyPatch,
    confirmed: bool,
    samples: int,
    bias: bool,
    nbest: bool,
    fail_redecode: bool,
    cuda_available: bool,
    unused_bytes: int,
    should_clear: bool,
) -> None:
    worker = _build_cache_worker(
        monkeypatch, bias=bias, nbest=nbest, fail_redecode=fail_redecode
    )
    empty_cache = Mock()
    allocated = 1024 * 1024 * 1024
    monkeypatch.setattr(torch.cuda, "is_available", lambda: cuda_available)
    monkeypatch.setattr(torch.cuda, "memory_allocated", lambda: allocated)
    monkeypatch.setattr(torch.cuda, "memory_reserved", lambda: allocated + unused_bytes)
    monkeypatch.setattr(torch.cuda, "empty_cache", empty_cache)

    request = SpeechExtractorResult(
        session_id="test",
        start_at=0.0,
        confirmed=confirmed,
        voice=np.ones(samples, dtype=np.int16),
    )
    worker.recognize(request)
    assert empty_cache.call_count == (1 if should_clear else 0)


def test_cuda_cache_clear_failure_preserves_result_and_original_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = _build_cache_worker(monkeypatch, bias=False)
    allocated = 1024 * 1024 * 1024
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "memory_allocated", lambda: allocated)
    monkeypatch.setattr(
        torch.cuda,
        "memory_reserved",
        lambda: allocated + CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES,
    )
    monkeypatch.setattr(
        torch.cuda, "empty_cache", Mock(side_effect=RuntimeError("cuda clear boom"))
    )

    request = SpeechExtractorResult(
        session_id="test",
        start_at=0.0,
        confirmed=True,
        voice=np.ones(CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES, dtype=np.int16),
    )
    # 認識成功時はキャッシュ回収失敗でも結果を返す
    result, _trace = worker.recognize(request)
    assert result.result == [("たぶんねです", None)]

    # 認識自体が失敗した場合は元の例外を維持し、回収失敗で上書きしない
    monkeypatch.setattr(
        worker.s2t, "encode", Mock(side_effect=ValueError("encode boom"))
    )
    with pytest.raises(ValueError, match="encode boom"):
        worker.recognize(request)
