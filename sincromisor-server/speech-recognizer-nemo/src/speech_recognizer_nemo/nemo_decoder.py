"""GPU 認識器が要求内で使う符号化結果、CPU 退避/復帰、一時的なビーム探索設定を管理する。

精度検証と層単位 INT8 量子化は `nemo_precision` へ分離している。
"""

import gc
import logging
from abc import ABC, abstractmethod
from collections.abc import Generator
from contextlib import AbstractContextManager, contextmanager, nullcontext
from dataclasses import dataclass, replace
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
from .nemo_precision import (
    apply_decoder_precision,
    quantize_encoder_int8_layerwise,
    require_cuda_bf16,
    validate_precision,
)

type EncodedAudio = tuple[torch.Tensor, torch.Tensor]

__all__ = [
    "DecodingOverride",
    "EncodedAudio",
    "NemoDecoder",
    "RecognizerPrecision",
    "apply_decoder_precision",
    "quantize_encoder_int8_layerwise",
    "require_cuda_bf16",
    "validate_precision",
]


@dataclass(frozen=True)
class DecodingOverride:
    """再デコード時だけ一時的に差し替える NeMo decoding 設定の差分。"""

    strategy: str | None = None
    beam_size: int | None = None
    return_best_hypothesis: bool | None = None
    boosting_phrases: tuple[str, ...] | None = None
    boosting_tree_alpha: float = 0.0
    allow_cuda_graphs: bool | None = None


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
        """モデル重みが現在 CPU へ退避中かどうかを返す。"""
        return self._offloaded_to_cpu

    def offload_to_cpu(self) -> bool:
        """CUDA 上のモデル重みを精度を維持したまま CPU へ退避し、VRAM キャッシュを解放する。

        BF16 重みをそのまま CPU へ移すことでホスト RAM 消費も抑え、復帰時の再変換コストを避ける。
        転送開始時点で退避状態へ倒すことで、途中失敗しても次回要求の ensure_on_cuda() が
        全サブモジュールを整合した CUDA 配置へ修復できるようにする。
        既に CPU 退避済み、または CPU 専用ロード時は何もせず False を返す。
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
        """CPU へ退避中のモデルを元の精度・デバイス配置で CUDA へ復帰させる。

        復帰途中で失敗した場合は例外トレースバックの参照を解放したうえで、
        残存 GPU 重みを各サブモジュール単位で可能な限り CPU へ戻しキャッシュを解放する。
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
            # 復号器がデバイス依存状態（CUDA Graph 等）を保持していても復帰後に再構築する。
            default_decoding = getattr(self, "default_decoding_config", None)
            change_decoding = getattr(self.model, "change_decoding_strategy", None)
            if default_decoding is not None and callable(change_decoding):
                change_decoding(OmegaConf.create(default_decoding), verbose=False)
            self._offloaded_to_cpu = False
            return True
        except BaseException as error:
            # 失敗したフレームが GPU テンソルを握り続けないよう先に参照を解放する。
            clear_frames(error.__traceback__)
            self._rollback_to_cpu_best_effort()
            self._offloaded_to_cpu = True
            raise

    def _rollback_to_cpu_best_effort(self) -> None:
        """CUDA 復帰失敗時に、一部モジュールが失敗しても残りの CPU 回収とキャッシュ解放を継続する。"""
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
        """モデルの前処理に合わせて 16 kHz の PCM を符号化する。"""

    @abstractmethod
    def decode_with_score(self, encoded: EncodedAudio) -> list[tuple[str, float]]:
        """現在の復号設定で仮説を作り、本文と比較用スコアを返す。"""

    def _inference_device(self) -> torch.device:
        """エンコーダを優先して推論デバイスを返す。

        未使用の CTC 層を CPU へ退避している構成でも、推論実行先の GPU デバイスを
        誤認しないように `encoder` のパラメータから参照する。
        """
        encoder = getattr(self.model, "encoder", None)
        if encoder is not None:
            param = next(encoder.parameters(), None)
            if param is not None:
                return param.device
        return next(self.model.parameters()).device

    def _autocast_context(self, device: torch.device) -> AbstractContextManager[object]:
        """BF16/INT8 指定かつ CUDA 実行時だけ BF16 autocast を有効化する。"""
        if self.precision in ("bf16", "int8") and device.type == "cuda":
            return torch.amp.autocast(device_type="cuda", dtype=torch.bfloat16)
        return nullcontext()

    @contextmanager
    def _inference(
        self, audio: np.ndarray | torch.Tensor
    ) -> Generator[NemoTranscribeConfig]:
        """採用 NeMo の推論準備・復元を使い、dither・pad_to・eval・凍結状態を揃える。"""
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
        """正規化済み波形を NeMo の配列入力経路へ渡し、短い音声にも同じ余白を付ける。"""
        with self._inference(audio) as config:
            # 採用版の Tensor 入力経路で dtype・最小長・バッチ化を維持する。
            loader = self.model._transcribe_input_processing(audio, config)  # noqa: SLF001  # reason: 採用NeMoの入力処理を複製しない。
            signal, length, *_ = next(iter(loader))
            device = self._inference_device()
            # preprocessor 内部は autocast 無効で FP32 計算され、encoder 以降は BF16 で実行される。
            with self._autocast_context(device):
                return self.model.forward(
                    input_signal=signal.to(device),
                    input_signal_length=length.to(device),
                )

    def build_decoding_config(
        self, override: DecodingOverride | None = None
    ) -> DictConfig:
        """一時的な decoding strategy 差し替え用 config を構築する。"""
        resolved = override or DecodingOverride()
        config: DictConfig = OmegaConf.create(self.default_decoding_config)
        if resolved.strategy is not None:
            config.strategy = resolved.strategy
        if resolved.beam_size is not None:
            config.beam.beam_size = resolved.beam_size
        if resolved.return_best_hypothesis is not None:
            config.beam.return_best_hypothesis = resolved.return_best_hypothesis
        if resolved.allow_cuda_graphs is not None:
            config.beam.allow_cuda_graphs = resolved.allow_cuda_graphs
        if resolved.boosting_phrases:
            # context biasing では辞書語を boosting tree に投入して、beam 探索を誘導する。
            config.beam.boosting_tree = OmegaConf.structured(
                BoostingTreeModelConfig(
                    key_phrases_list=list(resolved.boosting_phrases),
                    use_triton=False,
                )
            )
            config.beam.boosting_tree_alpha = resolved.boosting_tree_alpha
        return config

    def decode_candidates(
        self,
        encoded: EncodedAudio,
        override: DecodingOverride | None = None,
    ) -> list[tuple[str, float]]:
        """同一要求のエンコード結果を、一時的な設定で候補へ再デコードする。"""
        resolved = override or DecodingOverride()
        # 逐次切り替える MALSD の探索では、前の復号器の CUDA グラフを使い回さない。
        if resolved.strategy == "malsd_batch" and resolved.allow_cuda_graphs is None:
            resolved = replace(resolved, allow_cuda_graphs=False)
        config = self.build_decoding_config(
            replace(resolved, return_best_hypothesis=False)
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
