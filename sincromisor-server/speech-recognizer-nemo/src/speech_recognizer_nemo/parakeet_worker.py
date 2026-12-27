"""累積PCMをParakeetのTDTで復号し、確定した字幕に辞書補正を適用する。"""

import logging
from dataclasses import asdict
from math import isfinite
from pathlib import Path
from typing import Any

import numpy as np
import torch
from nemo.collections.asr.models import EncDecHybridRNNTCTCBPEModel
from omegaconf import OmegaConf
from sincro_config import SincromisorLoggerConfig
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import (
    RecognizerPostProcessor,
    RecognizerPostProcessorResult,
)

from .confirmed_recognition import (
    ConfirmedRecognitionWorker,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
)
from .confirmed_tail_cache import ConfirmedTailSnapshot, ExecutionDiagnostics
from .nemo_decoder import (
    EncodedAudio,
    NemoDecoder,
    RecognizerPrecision,
    apply_decoder_precision,
    require_cuda_bf16,
    validate_precision,
)
from .partial_session import PartialRecognitionConfig


class ParakeetDecoder(NemoDecoder):
    """TDTの単一仮説とビーム探索の候補列を同じ内部形式へ揃える。"""

    def __init__(self, asset: Path, *, precision: RecognizerPrecision = "bf16") -> None:
        """照合済みの重みをCPU経由で復元し、要求精度でGPU上のTDT設定を確定する。

        `bf16`指定時はモデル読込前にCUDAのネイティブBF16対応を検証し、未対応環境で
        暗黙にFP32へ戻さず起動失敗させる。未使用のCTC系層はCPUへ留めてVRAMを節約する。
        """
        validated_precision = validate_precision(precision)
        if not torch.cuda.is_available():
            raise RuntimeError("Parakeet requires a CUDA device")
        if validated_precision in ("bf16", "int8"):
            require_cuda_bf16()
        # FP32の重みを直接GPUへ展開すると一時的に約2倍のVRAMを消費するため、
        # まずCPUへ復元してから必要層だけを要求精度でCUDAへ移す。
        model = EncDecHybridRNNTCTCBPEModel.restore_from(
            str(asset), map_location=torch.device("cpu")
        ).eval()
        self.model = model
        self.precision = validated_precision
        self.offload_ctc = True
        self.cuda_device = torch.device("cuda:0")
        self._offloaded_to_cpu = False
        apply_decoder_precision(
            model,
            validated_precision,
            device=self.cuda_device,
            offload_ctc=True,
        )
        if (
            self._inference_device().type != "cuda"
            or model.cur_decoder != "rnnt"
            or not model.decoding.durations
        ):
            raise ValueError("Parakeet requires a TDT decoder on CUDA")
        # NeMoのCUDA Graph初期化は同じプロセスのWebSocket受付に影響する。
        # GPUでの通常復号を使い、辞書候補の再探索後もこの設定へ戻す。
        config = OmegaConf.create(model.cfg.decoding)
        OmegaConf.update(config, "greedy.use_cuda_graph_decoder", False, force_add=True)
        model.change_decoding_strategy(config, verbose=False)
        self.default_decoding_config = OmegaConf.create(model.cfg.decoding)

    def encode(self, audio: np.ndarray) -> EncodedAudio:
        """入力の整数PCMを従来の配列転写と同じ振幅で符号化する。"""
        return self.encode_waveform(audio.astype(np.float32) / 32768.0)

    @torch.inference_mode()
    def decode_with_score(self, encoded: EncodedAudio) -> list[tuple[str, float]]:
        """一発話分の仮説を取り出す。スコアは辞書候補の採否にだけ使う。"""
        with self._inference(encoded[0]), self._autocast_context(encoded[0].device):
            (hypotheses,) = self.model.decoding.rnnt_decoder_predictions_tensor(
                *encoded, return_hypotheses=True
            )
        rows = hypotheses if isinstance(hypotheses, list) else [hypotheses]
        candidates = []
        for hyp in rows:
            score = float(hyp.score)
            if not isinstance(hyp.text, str) or not isfinite(score):
                raise ValueError("Invalid Parakeet hypothesis")
            candidates.append((hyp.text, score))
        return candidates


class ParakeetWorker(ConfirmedRecognitionWorker):
    """通常のTDT仮説を起点に、保留した読みの表記だけを追加探索で補強する。"""

    retry_after_bias_failure = False

    def __init__(
        self,
        asset: Path,
        dictionary: ProperNounDictionary,
        context_biasing: ProperNounContextBiasingConfig,
        nbest_reranking: ProperNounNbestRerankingConfig,
        *,
        precision: RecognizerPrecision = "bf16",
        partial_config: PartialRecognitionConfig | None = None,
    ) -> None:
        self.logger = logging.getLogger("sincro.ParakeetWorker")
        self.log_conversation = SincromisorLoggerConfig.conversation_enabled()
        self.s2t = ParakeetDecoder(asset, precision=precision)
        self.proper_noun_dictionary = dictionary
        self.post_processor = RecognizerPostProcessor(dictionary)
        self.context_biasing_config = context_biasing
        self.nbest_reranking_config = nbest_reranking
        self.partial_config = partial_config or PartialRecognitionConfig()

    def _biasing_phrases(
        self, corrected: RecognizerPostProcessorResult
    ) -> tuple[str, ...]:
        """同じ要求の保留語に対応する表記を、出現順に一度ずつ補強木へ渡す。"""
        return tuple(
            dict.fromkeys(
                candidate.surface
                for match in corrected.deferred_matches
                for candidate in match.candidates
            )
        )

    def _biasing_result(
        self, primary: list[tuple[str, float]]
    ) -> tuple[tuple[str, float | None], ...]:
        """全文を差し替える前に、同じ発話内の一意読みも通常結果と同じ表記に直す。"""
        return self.post_processor.apply(tuple(primary)).corrected_result

    def _build_postprocess_trace(
        self, corrected: RecognizerPostProcessorResult
    ) -> dict[str, Any]:
        """通常の補正記録は欠測スコアを保ち、探索の採否を別の項目に記録する。"""
        return {
            **asdict(corrected),
            "raw_result": [(text, None) for text, _ in corrected.raw_result],
            "corrected_result": [
                (text, None) for text, _ in corrected.corrected_result
            ],
            "model": "parakeet",
            "decode_path": "baseline",
            "decision_reason": "unique_yomi_postprocess_applied"
            if corrected.changed
            else "kept_baseline_after_unique_yomi_postprocess",
        }

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """仮説の内部スコアで採否を決め、利用側へは本文スコアを欠測として返す。"""
        result, trace = self._recognize(request)
        result.result = [(text, None) for text, _ in result.result]
        return result, trace

    def recognize_with_diagnostics(
        self, request: SpeechExtractorResult, /
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None, ExecutionDiagnostics]:
        """通常認識と診断を返し、本文スコアは欠測契約へ揃える。"""
        result, trace, diagnostics = self._recognize_with_diagnostics(request)
        result.result = [(text, None) for text, _ in result.result]
        return result, trace, diagnostics

    def recognize_partial_and_snapshot(
        self,
        request: SpeechExtractorResult,
        /,
        *,
        from_preconfirm: bool = False,
    ) -> tuple[
        SpeechRecognizerResult,
        dict[str, object] | None,
        ConfirmedTailSnapshot,
    ]:
        """暫定応答は欠測スコアへ揃えつつ、スナップショットには辞書比較用の内部スコアを保持する。"""
        result, trace, snapshot = self._recognize_partial_snapshot(
            request, from_preconfirm=from_preconfirm
        )
        result.result = [(text, None) for text, _ in result.result]
        return result, trace, snapshot

    def confirm_from_snapshot(
        self,
        request: SpeechExtractorResult,
        snapshot: ConfirmedTailSnapshot,
        /,
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None, ExecutionDiagnostics]:
        """スナップショット再利用で確定し、本文スコアを欠測契約へ揃えて返す。"""
        result, trace, diagnostics = self._confirm_from_snapshot(request, snapshot)
        result.result = [(text, None) for text, _ in result.result]
        return result, trace, diagnostics
