"""GPU認識器が要求内で使う符号化結果、推論精度、一時的なビーム探索の設定を管理する。"""

import gc
import importlib
import logging
from abc import ABC, abstractmethod
from collections.abc import Callable, Generator
from contextlib import AbstractContextManager, contextmanager, nullcontext
from traceback import clear_frames

import numpy as np
import torch
from nemo.collections.asr.models import EncDecRNNTModel
from nemo.collections.asr.parts.context_biasing import BoostingTreeModelConfig
from nemo.collections.asr.parts.mixins.transcription import InternalTranscribeConfig
from nemo.collections.asr.parts.mixins.transcription import (
    TranscribeConfig as NemoTranscribeConfig,
)
from omegaconf import DictConfig, OmegaConf

from .models.SpeechRecognizerNemoProcessArgument import RecognizerPrecision

type EncodedAudio = tuple[torch.Tensor, torch.Tensor]

# TDT/RNNT推論で重みの精度変換対象とする中核モジュール。
# preprocessorはSTFTやメルフィルタバンクの数値劣化を防ぐためFP32に維持する。
_PRECISION_TARGET_MODULES = frozenset({"encoder", "decoder", "joint"})
# Parakeetの未使用CTC系モジュール。TDT専用運用ではGPUへ置かずCPUに留める。
_UNUSED_CTC_MODULES = frozenset({"ctc_decoder", "ctc_loss", "ctc_wer"})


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
    """BF16/INT8推論に必要なCUDA環境とネイティブBF16対応を検証する。

    Raises:
        RuntimeError: CUDAが利用できない、またはGPUがネイティブBF16非対応の場合。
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
        if config is None:
            config = loaded_cfg
        if quantize_fn is None:
            quantize_fn = loaded_fn

    quantized = 0

    def _quantize_module(mod: object) -> None:
        nonlocal quantized
        move = getattr(mod, "to", None)
        if callable(move):
            move(device=device, dtype=torch.bfloat16)

        def filter_fn(submod: object, _fqn: str) -> bool:
            nonlocal quantized
            if not isinstance(submod, linear_type):
                return False
            quantized += 1
            return True

        quantize_fn(mod, config, filter_fn=filter_fn)

    named_children = getattr(encoder, "named_children", None)
    children = list(named_children()) if callable(named_children) else []
    if children:
        for name, child in children:
            if name == "layers" and hasattr(child, "__iter__"):
                for layer in child:
                    _quantize_module(layer)
            else:
                _quantize_module(child)
    else:
        _quantize_module(encoder)

    if quantized == 0:
        raise RuntimeError(
            "Recognizer precision 'int8' matched zero linear layers in encoder."
        )
    return quantized


def apply_decoder_precision(
    model: EncDecRNNTModel,
    precision: RecognizerPrecision,
    *,
    device: torch.device,
    offload_ctc: bool = False,
    clear_cache: bool = True,
    already_quantized: bool = False,
) -> None:
    """NeMoモデルを必要な精度とデバイスへ配置し、初期化時の余剰キャッシュを回収する。

    特徴量前処理（`preprocessor`）はFP32のまま維持し、`encoder`・`decoder`・`joint`の
    重みだけを要求精度へ変換する。`int8`時は Conformer `encoder` の線形層を層単位で
    GPU 転送しつつ `torchao` weight-only INT8 へ量子化し、アイドル退避からの復帰時
    （`already_quantized=True`）は量子化済み `Int8Tensor` を再量子化せず CUDA へ戻す。
    `offload_ctc=True`では未使用のCTC系サブモジュールをCPUに留めてVRAM消費を抑える。
    """
    validated = validate_precision(precision)
    if validated in ("bf16", "int8"):
        if device.type != "cuda":
            raise RuntimeError(
                f"Recognizer precision {validated!r} requires a CUDA device. "
                "Set SINCRO_RECOGNIZER_PRECISION=fp32 to run on CPU."
            )
        require_cuda_bf16()

    target_dtype = torch.bfloat16 if validated in ("bf16", "int8") else torch.float32
    children = list(model.named_children())
    if children:
        for name, child in children:
            if offload_ctc and name in _UNUSED_CTC_MODULES:
                child.to(device=torch.device("cpu"))
            elif name == "preprocessor":
                child.to(device=device, dtype=torch.float32)
            elif name == "encoder" and validated == "int8":
                if already_quantized:
                    # 量子化済み Int8Tensor の型を維持したまま CUDA へ戻す。
                    child.to(device=device)
                else:
                    quantize_encoder_int8_layerwise(child, device=device)
            elif name in _PRECISION_TARGET_MODULES:
                child.to(device=device, dtype=target_dtype)
            else:
                child.to(device=device)
    else:
        if validated == "int8" and not already_quantized:
            quantize_encoder_int8_layerwise(model, device=device)
        elif validated == "int8":
            model.to(device=device)
        else:
            model.to(device=device, dtype=target_dtype)

    if clear_cache and device.type == "cuda" and torch.cuda.is_available():
        gc.collect()
        torch.cuda.empty_cache()


class NemoDecoder(ABC):
    """モデル固有の波形準備と仮説の解釈を除き、同じ符号化結果で復号を繰り返す。"""

    model: EncDecRNNTModel
    default_decoding_config: DictConfig
    precision: RecognizerPrecision = "fp32"
    offload_ctc: bool = False
    cuda_device: torch.device | None = None
    _offloaded_to_cpu: bool = False

    @property
    def is_offloaded_to_cpu(self) -> bool:
        """モデル重みが現在CPUへ退避中かどうかを返す。"""
        return self._offloaded_to_cpu

    def offload_to_cpu(self) -> bool:
        """CUDA上のモデル重みを精度を維持したままCPUへ退避し、VRAMキャッシュを解放する。

        BF16重みをそのままCPUへ移すことでホストRAM消費も抑え、復帰時の再変換コストを避ける。
        転送開始時点で退避状態へ倒すことで、途中失敗しても次回要求の ensure_on_cuda() が
        全サブモジュールを整合したCUDA配置へ修復できるようにする。
        既にCPU退避済み、またはCPU専用ロード時は何もせず False を返す。
        """
        if self.cuda_device is None or self._offloaded_to_cpu:
            return False
        if self._inference_device().type != "cuda":
            self._offloaded_to_cpu = True
            return False
        # 転送開始時点で要復帰状態にし、途中失敗後のデバイス不一致放置を防ぐ。
        self._offloaded_to_cpu = True
        try:
            children = list(self.model.named_children())
            if children:
                for _name, child in children:
                    child.to(device=torch.device("cpu"))
            else:
                self.model.to(device=torch.device("cpu"))
        except BaseException as error:
            clear_frames(error.__traceback__)
            raise
        finally:
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        return True

    def ensure_on_cuda(self) -> bool:
        """CPUへ退避中のモデルを元の精度・デバイス配置でCUDAへ復帰させる。

        復帰途中で失敗した場合は例外トレースバックの参照を解放したうえで、
        残存GPU重みを各サブモジュール単位で可能な限りCPUへ戻しキャッシュを解放する。
        """
        if self.cuda_device is None or not self._offloaded_to_cpu:
            return False
        try:
            # 復帰遅延を抑えるため、復帰直後の empty_cache はスキップする。
            apply_decoder_precision(
                self.model,
                self.precision,
                device=self.cuda_device,
                offload_ctc=self.offload_ctc,
                clear_cache=False,
                already_quantized=(self.precision == "int8"),
            )
            # 復号器がデバイス依存状態（CUDA Graph等）を保持していても復帰後に再構築する。
            default_decoding = getattr(self, "default_decoding_config", None)
            change_decoding = getattr(self.model, "change_decoding_strategy", None)
            if default_decoding is not None and callable(change_decoding):
                change_decoding(OmegaConf.create(default_decoding), verbose=False)
            self._offloaded_to_cpu = False
            return True
        except BaseException as error:
            # 失敗したフレームがGPUテンソルを握り続けないよう先に参照を解放する。
            clear_frames(error.__traceback__)
            self._rollback_to_cpu_best_effort()
            self._offloaded_to_cpu = True
            raise

    def _rollback_to_cpu_best_effort(self) -> None:
        """CUDA復帰失敗時に、一部モジュールが失敗しても残りのCPU回収とキャッシュ解放を継続する。"""
        logger = logging.getLogger(__name__)
        children = list(self.model.named_children())
        if children:
            for name, child in children:
                try:
                    child.to(device=torch.device("cpu"))
                except Exception:
                    logger.warning(
                        "Failed to roll back submodule %s to CPU after CUDA restore failure.",
                        name,
                        exc_info=True,
                    )
        else:
            try:
                self.model.to(device=torch.device("cpu"))
            except Exception:
                logger.warning(
                    "Failed to roll back model to CPU after CUDA restore failure.",
                    exc_info=True,
                )
        gc.collect()
        try:
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            logger.warning(
                "Failed to clear CUDA cache after restore rollback.",
                exc_info=True,
            )

    @abstractmethod
    def encode(self, audio: np.ndarray) -> EncodedAudio:
        """モデルの前処理に合わせて16 kHzのPCMを符号化する。"""

    @abstractmethod
    def decode_with_score(self, encoded: EncodedAudio) -> list[tuple[str, float]]:
        """現在の復号設定で仮説を作り、本文と比較用スコアを返す。"""

    def _inference_device(self) -> torch.device:
        """エンコーダを優先して推論デバイスを返す。

        未使用のCTC層をCPUへ退避している構成でも、推論実行先のGPUデバイスを
        誤認しないように`encoder`のパラメータから参照する。
        """
        encoder = getattr(self.model, "encoder", None)
        if encoder is not None:
            param = next(encoder.parameters(), None)
            if param is not None:
                return param.device
        return next(self.model.parameters()).device

    def _autocast_context(self, device: torch.device) -> AbstractContextManager[object]:
        """BF16/INT8指定かつCUDA実行時だけBF16 autocastを有効化する。"""
        if self.precision in ("bf16", "int8") and device.type == "cuda":
            return torch.amp.autocast(device_type="cuda", dtype=torch.bfloat16)
        return nullcontext()

    @contextmanager
    def _inference(
        self, audio: np.ndarray | torch.Tensor
    ) -> Generator[NemoTranscribeConfig]:
        """採用NeMoの推論準備・復元を使い、dither・pad_to・eval・凍結状態を揃える。"""
        config = NemoTranscribeConfig(
            batch_size=1,
            return_hypotheses=True,
            num_workers=0,
            verbose=False,
            _internal=InternalTranscribeConfig(),
        )
        try:
            self.model._transcribe_on_begin(audio, config)  # noqa: SLF001  # reason: 採用NeMoの状態準備を複製せず利用する。
            yield config
        finally:
            self.model._transcribe_on_end(config)  # noqa: SLF001  # reason: 採用NeMoと同じ復元を例外時も実行する。

    @torch.inference_mode()
    def encode_waveform(self, audio: np.ndarray) -> EncodedAudio:
        """正規化済み波形をNeMoの配列入力経路へ渡し、短い音声にも同じ余白を付ける。"""
        with self._inference(audio) as config:
            # 採用版のTensor入力経路でdtype・最小長・バッチ化を維持する。
            loader = self.model._transcribe_input_processing(audio, config)  # noqa: SLF001  # reason: 採用NeMoの入力処理を複製しない。
            signal, length, *_ = next(iter(loader))
            device = self._inference_device()
            # preprocessor内部はautocast無効でFP32計算され、encoder以降はBF16で実行される。
            with self._autocast_context(device):
                return self.model.forward(
                    input_signal=signal.to(device),
                    input_signal_length=length.to(device),
                )

    def build_decoding_config(
        self,
        *,
        strategy: str | None = None,
        beam_size: int | None = None,
        return_best_hypothesis: bool | None = None,
        boosting_phrases: list[str] | None = None,
        boosting_tree_alpha: float = 0.0,
        allow_cuda_graphs: bool | None = None,
    ) -> DictConfig:
        """一時的な decoding strategy 差し替え用 config を構築する。"""
        config: DictConfig = OmegaConf.create(self.default_decoding_config)

        if strategy is not None:
            config.strategy = strategy
        if beam_size is not None:
            config.beam.beam_size = beam_size
        if return_best_hypothesis is not None:
            config.beam.return_best_hypothesis = return_best_hypothesis
        if allow_cuda_graphs is not None:
            config.beam.allow_cuda_graphs = allow_cuda_graphs

        if boosting_phrases:
            # context biasing では辞書語を boosting tree に投入して、beam 探索を誘導する。
            config.beam.boosting_tree = OmegaConf.structured(
                BoostingTreeModelConfig(
                    key_phrases_list=boosting_phrases,
                    use_triton=False,
                )
            )
            config.beam.boosting_tree_alpha = boosting_tree_alpha

        return config

    def decode_candidates(
        self,
        encoded: EncodedAudio,
        *,
        strategy: str | None = None,
        beam_size: int | None = None,
        boosting_phrases: list[str] | None = None,
        boosting_tree_alpha: float = 0.0,
        allow_cuda_graphs: bool | None = None,
    ) -> list[tuple[str, float]]:
        """同一要求のエンコード結果を、一時的な設定で候補へ再デコードする。"""
        # 逐次切り替えるMALSDの探索では、前の復号器のCUDAグラフを使い回さない。
        if strategy == "malsd_batch" and allow_cuda_graphs is None:
            allow_cuda_graphs = False
        config = self.build_decoding_config(
            strategy=strategy,
            beam_size=beam_size,
            return_best_hypothesis=False,
            boosting_phrases=boosting_phrases,
            boosting_tree_alpha=boosting_tree_alpha,
            allow_cuda_graphs=allow_cuda_graphs,
        )
        original_config: DictConfig = OmegaConf.create(self.model.cfg.decoding)
        try:
            # worker 側で baseline / context biasing / N-best を切り替えるため、
            # ここでのみ一時的に decoding config を入れ替える。
            self.model.change_decoding_strategy(config, verbose=False)
            return self.decode_with_score(encoded)
        finally:
            # 次の推論へ設定が漏れないよう、元の config を必ず復元する。
            self.model.change_decoding_strategy(original_config, verbose=False)
