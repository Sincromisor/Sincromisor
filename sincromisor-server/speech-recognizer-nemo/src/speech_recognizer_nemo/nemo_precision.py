"""NeMo 認識モデルの精度検証・層別変換・Conformer INT8 量子化。

特徴量前処理（`preprocessor`）は数値劣化を防ぐため FP32 に維持し、
`encoder`・`decoder`・`joint` のみ要求精度へ配置する。`int8` 指定時は
Conformer `encoder` を層単位で GPU へ転送しつつ `torchao` INT8 へ量子化する。
"""

import gc
import importlib
from collections.abc import Callable
from dataclasses import dataclass

import torch
from nemo.collections.asr.models import EncDecRNNTModel

from .models.SpeechRecognizerNemoProcessArgument import RecognizerPrecision

# TDT/RNNT 推論で重みの精度変換対象とする中核モジュール。
_PRECISION_TARGET_MODULES = frozenset({"encoder", "decoder", "joint"})
# Parakeet の未使用 CTC 系モジュール。TDT 専用運用では GPU へ置かず CPU に留める。
_UNUSED_CTC_MODULES = frozenset({"ctc_decoder", "ctc_loss", "ctc_wer"})


@dataclass(frozen=True)
class PrecisionPlacementOptions:
    """NeMo モデル配置時のデバイス・CTC 退避・キャッシュ回収オプション。"""

    device: torch.device
    offload_ctc: bool = False
    clear_cache: bool = True
    already_quantized: bool = False


def validate_precision(precision: str) -> RecognizerPrecision:
    """推論精度指定を検証し、未対応値では暗黙フォールバックせず失敗させる。"""
    if precision == "bf16":
        return "bf16"
    if precision == "fp32":
        return "fp32"
    if precision == "int8":
        return "int8"
    raise ValueError(
        f"Unsupported recognizer precision: {precision!r}. "
        "Expected 'bf16', 'fp32', or 'int8'."
    )


def require_cuda_bf16() -> None:
    """BF16/INT8 推論に必要な CUDA 環境とネイティブ BF16 対応を検証する。

    Raises:
        RuntimeError: CUDA が利用できない、または GPU がネイティブ BF16 非対応の場合。
    """
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported(
        including_emulation=False
    ):
        raise RuntimeError(
            "Recognizer precision 'bf16'/'int8' requires CUDA with native bfloat16 support. "
            "Set SINCRO_RECOGNIZER_PRECISION=fp32 to use FP32 explicitly."
        )


def _load_torchao_int8() -> tuple[object, Callable[..., object]]:
    """torchao の INT8 weight-only 量子化設定と関数を遅延読み込みする。

    `torchao` が欠如している場合は `bf16` へ暗黙フォールバックせず失敗させる。
    """
    try:
        quant_mod = importlib.import_module("torchao.quantization")
    except ModuleNotFoundError as exc:
        raise RuntimeError(
            "Recognizer precision 'int8' requires torchao. "
            "Install the speech-recognizer-nemo dependency group or use 'bf16'."
        ) from exc
    config_cls = getattr(quant_mod, "Int8WeightOnlyConfig", None)
    quantize_fn = getattr(quant_mod, "quantize_", None)
    if config_cls is None or quantize_fn is None:
        raise RuntimeError("torchao.quantization.Int8WeightOnlyConfig is unavailable")
    if not callable(config_cls) or not callable(quantize_fn):
        raise TypeError("torchao.quantization symbols must be callable")
    return config_cls(), quantize_fn


class _LinearCounterFilter:
    """対象型の線形層だけを量子化対象として許可し、適用件数を数えるフィルタ。"""

    def __init__(self, linear_type: type) -> None:
        self._linear_type = linear_type
        self.count = 0

    def __call__(self, submod: object, _fqn: str) -> bool:
        if not isinstance(submod, self._linear_type):
            return False
        self.count += 1
        return True


def _iter_encoder_units(encoder: object) -> list[object]:
    """Conformer Encoder を層単位で処理するサブモジュール列を返す。"""
    named_children = getattr(encoder, "named_children", None)
    children = list(named_children()) if callable(named_children) else []
    if not children:
        return [encoder]
    units: list[object] = []
    for name, child in children:
        if name == "layers" and hasattr(child, "__iter__"):
            units.extend(child)
        else:
            units.append(child)
    return units


def quantize_encoder_int8_layerwise(
    encoder: object,
    *,
    device: torch.device,
    linear_type: type = torch.nn.Linear,
    quantize_fn: Callable[..., object] | None = None,
    config: object | None = None,
) -> int:
    """Conformer Encoder を層単位で GPU へ移しつつ線形層を INT8 weight-only 量子化する。

    Encoder 全体を BF16 のまま一度に GPU へ展開すると起動時の予約 VRAM が膨らむため、
    `layers` 配下などの各サブモジュールを 1 つずつ CUDA へ移してから即時 INT8 化する。
    """
    if config is None or quantize_fn is None:
        loaded_cfg, loaded_fn = _load_torchao_int8()
        config = config if config is not None else loaded_cfg
        quantize_fn = quantize_fn if quantize_fn is not None else loaded_fn

    linear_filter = _LinearCounterFilter(linear_type)
    for unit in _iter_encoder_units(encoder):
        move = getattr(unit, "to", None)
        if callable(move):
            move(device=device, dtype=torch.bfloat16)
        quantize_fn(unit, config, filter_fn=linear_filter)

    if linear_filter.count == 0:
        raise RuntimeError(
            "Recognizer precision 'int8' matched zero linear layers in encoder."
        )
    return linear_filter.count


def _place_child_module(
    name: str,
    child: torch.nn.Module,
    precision: RecognizerPrecision,
    options: PrecisionPlacementOptions,
) -> None:
    """単一サブモジュールを責務別の精度と配置先デバイスへ移す。"""
    if options.offload_ctc and name in _UNUSED_CTC_MODULES:
        child.to(device=torch.device("cpu"))
        return
    if name == "preprocessor":
        child.to(device=options.device, dtype=torch.float32)
        return
    if name == "encoder" and precision == "int8":
        if options.already_quantized:
            # 量子化済み Int8Tensor の型を維持したまま CUDA へ戻す。
            child.to(device=options.device)
        else:
            quantize_encoder_int8_layerwise(child, device=options.device)
        return
    if name in _PRECISION_TARGET_MODULES:
        target_dtype = (
            torch.bfloat16 if precision in ("bf16", "int8") else torch.float32
        )
        child.to(device=options.device, dtype=target_dtype)
        return
    child.to(device=options.device)


def apply_decoder_precision(
    model: EncDecRNNTModel,
    precision: RecognizerPrecision,
    *,
    device: torch.device,
    offload_ctc: bool = False,
    clear_cache: bool = True,
    already_quantized: bool = False,
) -> None:
    """NeMo モデルを必要な精度とデバイスへ配置し、初期化時の余剰キャッシュを回収する。"""
    validated = validate_precision(precision)
    if validated in ("bf16", "int8"):
        if device.type != "cuda":
            raise RuntimeError(
                f"Recognizer precision {validated!r} requires a CUDA device. "
                "Set SINCRO_RECOGNIZER_PRECISION=fp32 to run on CPU."
            )
        require_cuda_bf16()

    options = PrecisionPlacementOptions(
        device=device,
        offload_ctc=offload_ctc,
        clear_cache=clear_cache,
        already_quantized=already_quantized,
    )
    children = list(model.named_children())
    if children:
        for name, child in children:
            _place_child_module(name, child, validated, options)
    elif validated == "int8" and not already_quantized:
        quantize_encoder_int8_layerwise(model, device=device)
    elif validated == "int8":
        model.to(device=device)
    else:
        target_dtype = torch.bfloat16 if validated == "bf16" else torch.float32
        model.to(device=device, dtype=target_dtype)

    if clear_cache and device.type == "cuda" and torch.cuda.is_available():
        gc.collect()
        torch.cuda.empty_cache()
