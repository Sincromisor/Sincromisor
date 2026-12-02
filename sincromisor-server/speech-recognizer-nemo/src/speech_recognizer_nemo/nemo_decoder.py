"""GPU認識器が要求内で使う符号化結果と、一時的なビーム探索の設定を管理する。"""

from abc import ABC, abstractmethod
from collections.abc import Generator
from contextlib import contextmanager

import numpy as np
import torch
from nemo.collections.asr.models import EncDecRNNTModel
from nemo.collections.asr.parts.context_biasing import BoostingTreeModelConfig
from nemo.collections.asr.parts.mixins.transcription import InternalTranscribeConfig
from nemo.collections.asr.parts.mixins.transcription import (
    TranscribeConfig as NemoTranscribeConfig,
)
from omegaconf import DictConfig, OmegaConf

type EncodedAudio = tuple[torch.Tensor, torch.Tensor]


class NemoDecoder(ABC):
    """モデル固有の波形準備と仮説の解釈を除き、同じ符号化結果で復号を繰り返す。"""

    model: EncDecRNNTModel
    default_decoding_config: DictConfig

    @abstractmethod
    def encode(self, audio: np.ndarray) -> EncodedAudio:
        """モデルの前処理に合わせて16 kHzのPCMを符号化する。"""

    @abstractmethod
    def decode_with_score(self, encoded: EncodedAudio) -> list[tuple[str, float]]:
        """現在の復号設定で仮説を作り、本文と比較用スコアを返す。"""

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
            device = next(self.model.parameters()).device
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
