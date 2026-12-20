"""GPU認識器の通常復号に辞書補正を適用し、確定時の保留語だけを再探索する。"""

from dataclasses import dataclass
from logging import Logger
from time import perf_counter
from traceback import clear_frames
from typing import Any

import torch
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import (
    RecognizerPostProcessor,
    RecognizerPostProcessorResult,
)
from sincro_recognizer.recognizer_worker import RecognitionSession

from .candidate_ranking import (
    build_candidate_trace,
    resolve_deferred_candidates,
    result_text,
    score_nbest_candidates,
)
from .nemo_decoder import EncodedAudio, NemoDecoder
from .partial_session import PartialRecognitionConfig, PartialRecognitionSession
from .recognition_log import log_recognition

# 長い確定発話や再デコード後に予約キャッシュが居座るのを防ぐための回収しきい値。
# 通常の短い会話発話（数秒程度）で毎回 empty_cache() の同期負荷を掛けないよう
# 10秒（16 kHz で 160,000 サンプル）を長発話の区切りとし、同居する LLM や音声翻訳へ
# 返還する実益がある 128 MiB 以上の未使用予約領域が残っている場合だけ解放する。
CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES = 16000 * 10
CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES = 128 * 1024 * 1024


@dataclass
class _RedecodeTracker:
    """単一要求内で文脈補強・N-best再デコードを実行したかを記録する。"""

    executed: bool = False


@dataclass(frozen=True)
class ProperNounContextBiasingConfig:
    """確定した発話で辞書語を補強する際の探索幅と補強木の重み。"""

    enabled: bool
    beam_size: int
    strategy: str = "malsd_batch"
    boosting_tree_alpha: float = 1.0


@dataclass(frozen=True)
class ProperNounNbestRerankingConfig:
    """保留語の表記を選び直すための探索方式と候補数。"""

    enabled: bool
    beam_size: int
    strategy: str = "alsd"


class ConfirmedRecognitionWorker:
    """実行器の直列推論で符号化結果を共有し、採用した本文と判断記録を返す。"""

    # ReazonSpeechでは補強の失敗後にも独立したN-best探索を試す。
    retry_after_bias_failure = True
    s2t: NemoDecoder
    logger: Logger
    log_conversation: bool
    proper_noun_dictionary: ProperNounDictionary
    post_processor: RecognizerPostProcessor
    context_biasing_config: ProperNounContextBiasingConfig
    nbest_reranking_config: ProperNounNbestRerankingConfig
    partial_config: PartialRecognitionConfig = PartialRecognitionConfig()

    def recognize(
        self, request: SpeechExtractorResult, /
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """共有GPUモデルで一要求を認識・補正する。派生クラスが本文スコア形式を確定する。"""
        return self._recognize(request)

    def new_session(self) -> RecognitionSession:
        """接続固有の暫定認識状態（throttled間隔・CPU逐次状態）を持つセッションを返す。"""
        return PartialRecognitionSession(self, self.partial_config)

    def close(self) -> None:
        """共有モデルの解放は実行器の終了に委ねる。"""

    @property
    def is_offloaded_to_cpu(self) -> bool:
        """共有GPUモデルが現在CPUへ退避中かを返す。"""
        return bool(getattr(self.s2t, "is_offloaded_to_cpu", False))

    def prewarm_on_cuda(self) -> bool:
        """CPU退避中の共有GPUモデルを推論前に先読みでCUDAへ復帰させる。"""
        return self._ensure_model_on_cuda()

    def offload_to_cpu(self) -> bool:
        """アイドル時に共有GPUモデルをCPUへ退避し、所要時間を構造化ログへ記録する。"""
        offload = getattr(self.s2t, "offload_to_cpu", None)
        if offload is None:
            return False
        started = perf_counter()
        try:
            offloaded = bool(offload())
        except Exception:
            self.logger.warning(
                {
                    "event": "recognizer_model_offload",
                    "action": "offload_to_cpu",
                    "precision": getattr(self.s2t, "precision", "unknown"),
                    "duration_ms": (perf_counter() - started) * 1000,
                    "outcome": "failed",
                },
                exc_info=True,
            )
            raise
        if offloaded:
            self.logger.info(
                {
                    "event": "recognizer_model_offload",
                    "action": "offload_to_cpu",
                    "precision": getattr(self.s2t, "precision", "unknown"),
                    "duration_ms": (perf_counter() - started) * 1000,
                    "outcome": "success",
                }
            )
        return offloaded

    def _ensure_model_on_cuda(self) -> bool:
        """CPU退避中のモデルを推論前にCUDAへ復帰し、所要時間を構造化ログへ記録する。"""
        ensure = getattr(self.s2t, "ensure_on_cuda", None)
        if ensure is None:
            return False
        started = perf_counter()
        try:
            restored = bool(ensure())
        except BaseException as error:
            clear_frames(error.__traceback__)
            self.logger.warning(
                {
                    "event": "recognizer_model_offload",
                    "action": "restore_to_cuda",
                    "precision": getattr(self.s2t, "precision", "unknown"),
                    "duration_ms": (perf_counter() - started) * 1000,
                    "outcome": "failed",
                },
                exc_info=True,
            )
            raise
        if restored:
            self.logger.info(
                {
                    "event": "recognizer_model_offload",
                    "action": "restore_to_cuda",
                    "precision": getattr(self.s2t, "precision", "unknown"),
                    "duration_ms": (perf_counter() - started) * 1000,
                    "outcome": "success",
                }
            )
        return restored

    def _recognize(
        self,
        spe_result: SpeechExtractorResult,
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """音声を認識・補正し、GPU参照を含まない結果と保存用補正情報を返す。"""
        start_t = perf_counter()
        # 暫定・確定とも一要求内だけで所有し、保存や次要求へ持ち越さない。
        encoded: EncodedAudio | None = None
        redecode_tracker = _RedecodeTracker()
        try:
            self._ensure_model_on_cuda()
            encoded = self.s2t.encode(spe_result.voice)
            raw_result = self.s2t.decode_with_score(encoded)
            sr_result = SpeechRecognizerResult(
                session_id=spe_result.session_id,
                speech_id=spe_result.speech_id,
                sequence_id=spe_result.sequence_id,
                start_at=spe_result.start_at,
                confirmed=spe_result.confirmed,
                result=raw_result,
            )
            correction_trace = self.__apply_proper_noun_postprocess(
                sr_result=sr_result,
                encoded=encoded,
                confirmed=spe_result.confirmed,
                redecode_tracker=redecode_tracker,
            )
        except BaseException as error:
            # 例外を保持するFutureやログへ、完了した推論フレームのテンソルを残さない。
            clear_frames(error.__traceback__)
            raise
        finally:
            # 取消時も実行側がここまで回収してから接続資源を閉じる。
            del encoded
            self._maybe_clear_cuda_cache(
                confirmed=spe_result.confirmed,
                voice_size=int(spe_result.voice.size),
                used_redecode=redecode_tracker.executed,
            )
        log_recognition(
            self.logger,
            sr_result,
            int(spe_result.voice.size),
            perf_counter() - start_t,
            log_conversation=self.log_conversation,
        )
        return sr_result, correction_trace

    def _maybe_clear_cuda_cache(
        self,
        *,
        confirmed: bool,
        voice_size: int,
        used_redecode: bool,
    ) -> None:
        """長い確定発話や再デコード終了後に、未使用のCUDA予約キャッシュを回収する。

        通常の短い発話や暫定認識ではキャッシュ再利用を優先して呼ばない。
        `finally`から呼ばれるため、回収処理の失敗で認識結果や元の例外を上書きしないよう
        警告ログへ記録して継続する。
        """
        if not confirmed:
            return
        if not used_redecode and voice_size < CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES:
            return
        try:
            if not torch.cuda.is_available():
                return
            unused_reserved = (
                torch.cuda.memory_reserved() - torch.cuda.memory_allocated()
            )
            if unused_reserved >= CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES:
                torch.cuda.empty_cache()
        except Exception:
            self.logger.warning(
                "Failed to clear CUDA cache after confirmed recognition.",
                exc_info=True,
            )

    def __apply_proper_noun_postprocess(
        self,
        *,
        sr_result: SpeechRecognizerResult,
        encoded: EncodedAudio,
        confirmed: bool,
        redecode_tracker: _RedecodeTracker,
    ) -> dict[str, Any] | None:
        """固有名詞補正と、必要に応じた再デコード系の救済処理を適用する。"""
        if not confirmed or not self.post_processor.enabled:
            return None

        try:
            post_process_result = self.post_processor.apply(sr_result.result)
        except Exception:
            del encoded
            self.logger.warning("Proper noun post process failed.", exc_info=True)
            return None

        correction_trace = self._build_postprocess_trace(post_process_result)
        if post_process_result.changed:
            # 一意に確定できた辞書補正は、まず baseline 結果へ直接反映する。
            sr_result.result = list(post_process_result.corrected_result)

        # 曖昧語が残っている場合だけ、重い再デコード系で解決可能かを順に試す。
        biasing_trace = self.__apply_confirmed_context_biasing(
            encoded=encoded,
            post_process_result=post_process_result,
            redecode_tracker=redecode_tracker,
        )
        if biasing_trace is not None:
            correction_trace["context_biasing"] = biasing_trace
            if biasing_trace["adopted"]:
                sr_result.result = list(biasing_trace["selected_result"])
                correction_trace["decode_path"] = "context_biasing"
            correction_trace["decision_reason"] = biasing_trace["decision_reason"]

            if not self.retry_after_bias_failure and "error" in biasing_trace:
                del encoded
                return correction_trace

        nbest_trace = self.__apply_confirmed_nbest_reranking(
            encoded=encoded,
            post_process_result=post_process_result,
            current_result=tuple(sr_result.result),
            current_decode_path=correction_trace["decode_path"],
            redecode_tracker=redecode_tracker,
        )
        if nbest_trace is not None:
            correction_trace["nbest_reranking"] = nbest_trace
            if nbest_trace["adopted"]:
                sr_result.result = list(nbest_trace["selected_result"])
                correction_trace["decode_path"] = "nbest_rerank"
            correction_trace["decision_reason"] = nbest_trace["decision_reason"]

        # 失敗ログのtracebackから辿れる呼出元フレームにもテンソルを残さない。
        del encoded
        # 補正の詳細は機能用保存だけに渡し、運用ログへの本文の重複出力を避ける。
        return correction_trace

    def _build_postprocess_trace(
        self, post_process_result: RecognizerPostProcessorResult, /
    ) -> dict[str, Any]:
        """補正内容と判断理由を JSON へ出しやすい trace 形式へ整形する。"""
        return {
            "raw_text": post_process_result.raw_text,
            "corrected_text": post_process_result.corrected_text,
            "raw_result": list(post_process_result.raw_result),
            "corrected_result": list(post_process_result.corrected_result),
            "match_count": len(post_process_result.matches),
            "matched_entries": [
                {
                    "surface_before": match.surface_before,
                    "surface_after": match.surface_after,
                    "normalized_yomi": match.normalized_yomi,
                    "start_index": match.start_index,
                    "end_index": match.end_index,
                    "source_line": match.source_line,
                }
                for match in post_process_result.matches
            ],
            "deferred_yomi": list(post_process_result.deferred_yomi),
            "deferred_entries": [
                {
                    "normalized_yomi": deferred_match.normalized_yomi,
                    "start_index": deferred_match.start_index,
                    "end_index": deferred_match.end_index,
                    "reason": deferred_match.reason,
                    "context_hint": {
                        "left_surfaces": list(
                            deferred_match.context_hint.left_surfaces
                        ),
                        "right_surfaces": list(
                            deferred_match.context_hint.right_surfaces
                        ),
                    },
                    "candidates": [
                        {
                            "surface": candidate.surface,
                            "normalized_yomi": candidate.normalized_yomi,
                            "priority": candidate.priority,
                            "category": candidate.category,
                            "source_line": candidate.source_line,
                            "ambiguous": candidate.ambiguous,
                        }
                        for candidate in deferred_match.candidates
                    ],
                }
                for deferred_match in post_process_result.deferred_matches
            ],
            "decode_path": "baseline_with_unique_yomi_postprocess",
            "decision_reason": (
                "unique_yomi_postprocess_applied"
                if post_process_result.changed
                else "kept_baseline_after_unique_yomi_postprocess"
            ),
        }

    def __apply_confirmed_context_biasing(
        self,
        *,
        encoded: EncodedAudio,
        post_process_result: RecognizerPostProcessorResult,
        redecode_tracker: _RedecodeTracker,
    ) -> dict[str, Any] | None:
        """辞書語を key phrase に使って再デコードし、曖昧語が解けるか確認する。"""
        if not self.context_biasing_config.enabled:
            return None
        if not self.proper_noun_dictionary.entries:
            return {
                "enabled": True,
                "adopted": False,
                "decision_reason": "dictionary_unavailable",
            }
        if not post_process_result.deferred_matches:
            return {
                "enabled": True,
                "adopted": False,
                "decision_reason": "no_deferred_candidates_for_context_biasing",
            }

        key_phrases = self._biasing_phrases(post_process_result)
        if not key_phrases:
            return {
                "enabled": True,
                "adopted": False,
                "decision_reason": "empty_key_phrases",
            }

        start_t = perf_counter()
        redecode_tracker.executed = True
        try:
            biasing_candidates = self.s2t.decode_candidates(
                encoded,
                strategy=self.context_biasing_config.strategy,
                beam_size=self.context_biasing_config.beam_size,
                boosting_phrases=list(key_phrases),
                boosting_tree_alpha=self.context_biasing_config.boosting_tree_alpha,
                # confirmed 後の救済 decode は機能優先だが、malsd_batch の既定 CUDA graph
                # と競合すると後続の通常推論まで巻き込んで壊れるため安全側へ倒す。
                allow_cuda_graphs=False,
            )
            # 各仮説は全文の候補で、文脈補強では先頭の一文だけを比較する。
            biasing_result = self._biasing_result(biasing_candidates[:1])
        except Exception as exc:
            # tracebackの行情報は保ち、失敗した再デコードのテンソル参照を外す。
            clear_frames(exc.__traceback__)
            del encoded
            self.logger.warning("Proper noun context biasing failed.", exc_info=True)
            return {
                "enabled": True,
                "adopted": False,
                "decision_reason": "biasing_decode_failed",
                "error": repr(exc),
            }

        baseline_text = post_process_result.corrected_text
        biasing_text = result_text(biasing_result)
        resolved_candidates = resolve_deferred_candidates(
            biasing_text=biasing_text,
            post_process_result=post_process_result,
        )

        # 曖昧候補を実際に解決でき、かつ baseline と異なる場合だけ結果を採用する。
        adopted = bool(resolved_candidates) and biasing_text != baseline_text
        selected_result = (
            list(biasing_result)
            if adopted
            else list(post_process_result.corrected_result)
        )
        selected_text = biasing_text if adopted else baseline_text
        decision_reason = (
            "resolved_deferred_candidates_from_context_biasing"
            if adopted
            else "kept_baseline_after_context_biasing_compare"
        )
        if not resolved_candidates:
            decision_reason = "context_biasing_did_not_resolve_deferred_candidates"
        elif biasing_text == baseline_text:
            decision_reason = "context_biasing_matched_baseline_text"

        return {
            "enabled": True,
            "strategy": self.context_biasing_config.strategy,
            "beam_size": self.context_biasing_config.beam_size,
            "boosting_tree_alpha": self.context_biasing_config.boosting_tree_alpha,
            "key_phrases": list(key_phrases),
            "elapsed_seconds": perf_counter() - start_t,
            "biasing_result": list(biasing_result),
            "biasing_text": biasing_text,
            "baseline_text": baseline_text,
            "resolved_candidates": resolved_candidates,
            "adopted": adopted,
            "selected_text": selected_text,
            "selected_result": selected_result,
            "decision_reason": decision_reason,
        }

    def __apply_confirmed_nbest_reranking(
        self,
        *,
        encoded: EncodedAudio,
        post_process_result: RecognizerPostProcessorResult,
        current_result: tuple[tuple[str, float | None], ...],
        current_decode_path: str,
        redecode_tracker: _RedecodeTracker,
    ) -> dict[str, Any] | None:
        """N-best 候補群を辞書観点で再採点し、baseline より良い候補があれば採用する。"""
        if not self.nbest_reranking_config.enabled:
            return None
        if not self.proper_noun_dictionary.entries:
            return {
                "enabled": True,
                "adopted": False,
                "decision_reason": "dictionary_unavailable",
            }
        if not post_process_result.deferred_matches:
            return {
                "enabled": True,
                "strategy": self.nbest_reranking_config.strategy,
                "beam_size": self.nbest_reranking_config.beam_size,
                "adopted": False,
                "decision_reason": "no_deferred_candidates_for_nbest_reranking",
            }
        if current_decode_path == "context_biasing":
            return {
                "enabled": True,
                "strategy": self.nbest_reranking_config.strategy,
                "beam_size": self.nbest_reranking_config.beam_size,
                "adopted": False,
                "decision_reason": "context_biasing_already_adopted",
            }

        start_t = perf_counter()
        redecode_tracker.executed = True
        try:
            nbest_result = self.s2t.decode_candidates(
                encoded,
                strategy=self.nbest_reranking_config.strategy,
                beam_size=self.nbest_reranking_config.beam_size,
            )
        except Exception as exc:
            clear_frames(exc.__traceback__)
            del encoded
            self.logger.warning("Proper noun N-best reranking failed.", exc_info=True)
            return {
                "enabled": True,
                "strategy": self.nbest_reranking_config.strategy,
                "beam_size": self.nbest_reranking_config.beam_size,
                "adopted": False,
                "decision_reason": "nbest_decode_failed",
                "error": repr(exc),
            }

        candidate_traces = score_nbest_candidates(
            post_processor=self.post_processor,
            beam_size=self.nbest_reranking_config.beam_size,
            nbest_result=tuple(nbest_result),
            post_process_result=post_process_result,
        )
        raw_baseline_candidate = build_candidate_trace(
            candidate_result=post_process_result.raw_result,
            raw_text=post_process_result.raw_text,
            post_process_result=post_process_result,
        )
        current_baseline_candidate = build_candidate_trace(
            candidate_result=current_result,
            raw_text=result_text(current_result),
            post_process_result=post_process_result,
        )
        selected_candidate = (
            max(candidate_traces, key=lambda candidate: candidate["total_score"])
            if candidate_traces
            else None
        )

        # 曖昧語解決を最優先条件にし、単に model score が高いだけでは置き換えない。
        adopted = (
            selected_candidate is not None
            and selected_candidate["deferred_resolved_count"] > 0
            and selected_candidate["corrected_text"]
            != current_baseline_candidate["corrected_text"]
            and selected_candidate["total_score"]
            > current_baseline_candidate["total_score"]
        )
        selected_result = (
            selected_candidate["selected_result"]
            if adopted and selected_candidate is not None
            else list(current_result)
        )
        decision_reason = (
            "resolved_deferred_candidates_from_nbest_reranking"
            if adopted
            else "kept_baseline_after_nbest_reranking"
        )
        if not candidate_traces:
            decision_reason = "nbest_candidates_empty"
        elif (
            selected_candidate is not None
            and selected_candidate["deferred_resolved_count"] <= 0
        ):
            decision_reason = "nbest_reranking_did_not_resolve_deferred_candidates"
        elif (
            selected_candidate is not None
            and selected_candidate["corrected_text"]
            == current_baseline_candidate["corrected_text"]
        ):
            decision_reason = "nbest_reranking_matched_baseline_text"

        return {
            "enabled": True,
            "strategy": self.nbest_reranking_config.strategy,
            "beam_size": self.nbest_reranking_config.beam_size,
            "score_note": (
                "model_score is NeMo beam search score; larger is better, but it is not a probability"
            ),
            "elapsed_seconds": perf_counter() - start_t,
            "raw_baseline_candidate": raw_baseline_candidate,
            "current_baseline_candidate": current_baseline_candidate,
            "ranked_candidates": candidate_traces,
            "selected_candidate": selected_candidate,
            "adopted": adopted,
            "selected_text": result_text(tuple(selected_result)),
            "selected_result": selected_result,
            "decision_reason": decision_reason,
        }

    def _biasing_phrases(
        self, corrected: RecognizerPostProcessorResult
    ) -> tuple[str, ...]:
        """ReazonSpeechの探索には辞書全体の表記を使う。"""
        return self.proper_noun_dictionary.surfaces_for_biasing()

    def _biasing_result(
        self, primary: list[tuple[str, float]]
    ) -> tuple[tuple[str, float | None], ...]:
        """ReazonSpeechでは補強した先頭仮説の表記とスコアをそのまま比較する。"""
        return tuple(primary)
