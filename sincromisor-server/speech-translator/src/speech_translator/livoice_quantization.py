"""LIVoice モデルの weight-only 量子化設定と層単位 GPU 配置。

12 GB 級 GPU で BF16 全展開による起動時 OOM を防ぐため、量子化指定時は対象層を
1 モジュールずつ GPU へ移してから量子化し、最後に残りの非量子化層を転送する。
"""

import importlib
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, Protocol

from .models.process_argument import QuantizationMode

type QuantizationScope = Literal["thinker", "all"]

# 起動設定で受け付ける weight-only 量子化方式と INT4 カーネルの形状整合単位。
QUANTIZATION_MODES: tuple[QuantizationMode, ...] = (
    "bf16",
    "thinker-int8",
    "thinker-int4",
    "int4",
)
# PyTorch 標準の _weight_int4pack_mm (TILE_PACKED_TO_4D) が要求する入出力の倍数制約。
INT4_GROUP_SIZE = 128
INT4_OUT_FEATURES_ALIGN = 16

# INT4 (TILE_PACKED_TO_4D) の出力次元 16 倍数制約を満たさない既知の除外層（6565x1024）。
_INT4_ALLOWED_UNALIGNED_TARGETS = frozenset({"talker.llm_decoder"})


class DeviceMovable(Protocol):
    """`.to(device)` で配置先デバイスを変更できるモデル境界。"""

    def to(self, device: str) -> object: ...


@dataclass(frozen=True)
class QuantizationSpec:
    """量子化方式から解決した対象範囲・torchao 設定・入力次元の整合単位。"""

    scope: QuantizationScope
    config: object
    group_align: int


@dataclass(frozen=True)
class QuantizeOptions:
    """層単位の GPU 転送・量子化に使う実行時依存。"""

    linear_type: type
    sync_and_clear: Callable[[], None]
    spec: QuantizationSpec | None = None
    quantize_fn: Callable[..., object] | None = None


def validate_quantization(quantization: str) -> QuantizationMode:
    """量子化指定を検証し、未対応値では暗黙フォールバックせず失敗させる。"""
    if quantization == "bf16":
        return "bf16"
    if quantization == "thinker-int8":
        return "thinker-int8"
    if quantization == "thinker-int4":
        return "thinker-int4"
    if quantization == "int4":
        return "int4"
    raise ValueError(f"Unsupported quantization mode: {quantization}")


def build_quantization_spec(
    quantization: QuantizationMode,
) -> QuantizationSpec | None:
    """量子化方式から対象範囲・torchao 設定・入力次元の整合単位を返す。

    `bf16` では `torchao` を読み込まない。量子化指定時に `torchao` が欠如していれば、
    暗黙に `bf16` へ戻さず `RuntimeError` で起動を失敗させる。
    """
    if quantization == "bf16":
        return None
    try:
        quant_mod = importlib.import_module("torchao.quantization")
    except ModuleNotFoundError as exc:
        raise RuntimeError(
            f"LIVoice quantization '{quantization}' requires torchao"
        ) from exc
    if quantization == "thinker-int8":
        return QuantizationSpec("thinker", quant_mod.Int8WeightOnlyConfig(), 1)
    # 既定の PLAIN 形式は追加の mslk 依存を要求するため、PyTorch 標準カーネルで動く
    # TILE_PACKED_TO_4D と高速変換の TINYGEMM を明示指定する。
    packing_mod = importlib.import_module(
        "torchao.quantization.quantize_.workflows.int4.int4_packing_format"
    )
    algo_mod = importlib.import_module(
        "torchao.quantization.quantize_.workflows.int4.int4_choose_qparams_algorithm"
    )
    config = quant_mod.Int4WeightOnlyConfig(
        group_size=INT4_GROUP_SIZE,
        int4_packing_format=packing_mod.Int4PackingFormat.TILE_PACKED_TO_4D,
        int4_choose_qparams_algorithm=algo_mod.Int4ChooseQParamsAlgorithm.TINYGEMM,
    )
    scope: QuantizationScope = "thinker" if quantization == "thinker-int4" else "all"
    return QuantizationSpec(scope, config, INT4_GROUP_SIZE)


def _collect_extended_targets(model: object) -> list[tuple[str, object]]:
    """`scope="all"` 向けに追加量子化する audio_encoder・audio_proj・talker 層を集める。"""
    audio_encoder = getattr(model, "audio_encoder", None)
    encoder_body = getattr(audio_encoder, "encoder", None)
    encoder_layers = getattr(encoder_body, "layers", None)
    adapter = getattr(audio_encoder, "adapter", None)
    audio_proj = getattr(model, "audio_proj", None)
    talker = getattr(model, "talker", None)
    talker_decoder = getattr(talker, "decoder", None)
    talker_layers = getattr(talker_decoder, "layers", None)
    if (
        encoder_layers is None
        or len(encoder_layers) == 0
        or adapter is None
        or audio_proj is None
        or talker_layers is None
        or len(talker_layers) == 0
    ):
        raise RuntimeError(
            "LIVoice model is missing required audio_encoder/audio_proj/talker modules"
        )
    targets: list[tuple[str, object]] = [
        (f"audio_encoder.encoder.layers.{index}", layer)
        for index, layer in enumerate(encoder_layers)
    ]
    targets.append(("audio_encoder.adapter", adapter))
    targets.append(("audio_proj", audio_proj))
    targets.extend(
        (f"talker.decoder.layers.{index}", layer)
        for index, layer in enumerate(talker_layers)
    )
    for attr in ("thinker_proj", "fusion", "text_proj", "llm_decoder"):
        submod = getattr(talker, attr, None)
        if submod is None:
            raise RuntimeError(f"LIVoice model is missing talker.{attr}")
        targets.append((f"talker.{attr}", submod))
    return targets


def collect_quantization_targets(
    model: object, scope: QuantizationScope
) -> list[tuple[str, object]]:
    """層単位で GPU 転送・量子化する `(名前, モジュール)` 列を返す。

    `scope="thinker"` は `thinker_model.model.layers` のみ、`scope="all"` はさらに
    `audio_encoder`・`audio_proj`・`talker` 配下の線形層群を対象に含める。
    `thinker_model.lm_head` は `embed_tokens` と重み共有（`tie_word_embeddings=true`）
    されているため、独立量子化による共有解除と VRAM 増加を防ぐ目的で両スコープから除外する。
    """
    thinker_model = getattr(model, "thinker_model", None)
    thinker_body = getattr(thinker_model, "model", None)
    thinker_layers = getattr(thinker_body, "layers", None)
    if thinker_layers is None or len(thinker_layers) == 0:
        raise RuntimeError("LIVoice model is missing thinker_model.model.layers")
    targets: list[tuple[str, object]] = [
        (f"thinker_model.model.layers.{index}", layer)
        for index, layer in enumerate(thinker_layers)
    ]
    if scope == "all":
        targets.extend(_collect_extended_targets(model))
    return targets


def _is_aligned_linear(module: object, linear_type: type, group_align: int) -> bool:
    """量子化対象の線形層かつ INT4 カーネルの形状制約を満たすかを判定する。"""
    if not isinstance(module, linear_type):
        return False
    if group_align <= 1:
        return True
    in_features = getattr(module, "in_features", 0)
    out_features = getattr(module, "out_features", 0)
    return (
        isinstance(in_features, int)
        and isinstance(out_features, int)
        and in_features % group_align == 0
        and out_features % INT4_OUT_FEATURES_ALIGN == 0
    )


def _resolve_quantize_fn(
    quantize_fn: Callable[..., object] | None,
) -> Callable[..., object]:
    raw_quantize = (
        quantize_fn
        if quantize_fn is not None
        else getattr(importlib.import_module("torchao.quantization"), "quantize_", None)
    )
    if raw_quantize is None:
        raise RuntimeError("torchao.quantization.quantize_ is unavailable")
    if not callable(raw_quantize):
        raise TypeError("torchao.quantization.quantize_ must be callable")
    return raw_quantize


class _LinearQuantizationFilter:
    """モジュール配下の線形層を形状検証しつつ量子化対象数も集計するフィルタ。"""

    def __init__(
        self,
        prefix: str,
        quantization: QuantizationMode,
        linear_type: type,
        group_align: int,
    ) -> None:
        self._prefix = prefix
        self._quantization = quantization
        self._linear_type = linear_type
        self._group_align = group_align
        self.matched_count = 0

    def __call__(self, module: object, fqn: str) -> bool:
        if not isinstance(module, self._linear_type):
            return False
        if not _is_aligned_linear(module, self._linear_type, self._group_align):
            full_name = f"{self._prefix}.{fqn}" if fqn else self._prefix
            if full_name not in _INT4_ALLOWED_UNALIGNED_TARGETS:
                raise RuntimeError(
                    f"Unexpected unaligned linear layer for '{self._quantization}': {full_name}"
                )
            return False
        self.matched_count += 1
        return True


def _quantize_target(
    target_name: str,
    target: object,
    quantization: QuantizationMode,
    spec: QuantizationSpec,
    linear_type: type,
    apply_quant: Callable[..., object],
) -> int:
    """単一ターゲットへ量子化を適用し、量子化した線形層数を返す。"""
    if isinstance(target, linear_type):
        if _is_aligned_linear(target, linear_type, spec.group_align):
            apply_quant(
                target,
                spec.config,
                filter_fn=lambda mod, _fqn: isinstance(mod, linear_type),
            )
            return 1
        if target_name not in _INT4_ALLOWED_UNALIGNED_TARGETS:
            raise RuntimeError(
                f"Unexpected unaligned linear target for '{quantization}': {target_name}"
            )
        return 0

    linear_filter = _LinearQuantizationFilter(
        target_name, quantization, linear_type, spec.group_align
    )
    apply_quant(target, spec.config, filter_fn=linear_filter)
    return linear_filter.matched_count


def move_and_quantize_model(
    model: DeviceMovable,
    device: str,
    quantization: QuantizationMode,
    options: QuantizeOptions,
) -> int:
    """モデルを GPU へ配置し、指定時は層単位で weight-only 量子化を適用する。"""
    resolved_spec = (
        options.spec
        if options.spec is not None
        else build_quantization_spec(quantization)
    )
    if resolved_spec is None:
        model.to(device)
        options.sync_and_clear()
        return 0

    apply_quant = _resolve_quantize_fn(options.quantize_fn)
    quantized_count = 0
    for target_name, target in collect_quantization_targets(model, resolved_spec.scope):
        move = getattr(target, "to", None)
        if callable(move):
            move(device)
        quantized_count += _quantize_target(
            target_name,
            target,
            quantization,
            resolved_spec,
            options.linear_type,
            apply_quant,
        )

    if quantized_count == 0:
        raise RuntimeError(
            f"LIVoice quantization '{quantization}' matched zero linear layers"
        )
    model.to(device)
    options.sync_and_clear()
    return quantized_count
