"""確定発話の辞書補正 trace 構築と文脈補強・N-best 再デコード救済。

`ConfirmedRecognitionWorker` から再デコードと採否判断のロジックを切り離し、
すべての trace 辞書を `Any` を使わずに型付きデータ構造（`dict[str, object]`）で表現する。
"""

from collections.abc import Callable
from dataclasses import dataclass
from logging import Logger
from time import perf_counter
from traceback import clear_frames

from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import (
    RecognizerPostProcessor,
    RecognizerPostProcessorResult,
)

from .candidate_ranking import (
    build_candidate_trace,
    resolve_deferred_candidates,
    result_text,
    score_nbest_candidates,
)
from .nemo_decoder import DecodingOverride, EncodedAudio, NemoDecoder

type ScoredTokens = tuple[tuple[str, float | None], ...]


@dataclass
class RedecodeTracker:
    """単一要求内で文脈補強・N-best 再デコードを実行したかを記録する。"""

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


@dataclass(frozen=True)
class RedecodeDecision:
    """再デコード1段階の採否結果と保存用 trace をまとめる。"""

    trace: dict[str, object]
    adopted: bool
    selected_result: list[tuple[str, float | None]]
    decision_reason: str
    failed: bool = False


@dataclass(frozen=True)
class ContextBiasingInputs:
    """文脈補強再デコードの実行に必要な依存と入力を束ねる。"""

    decoder: NemoDecoder
    dictionary: ProperNounDictionary
    config: ProperNounContextBiasingConfig
    logger: Logger
    select_phrases: Callable[[RecognizerPostProcessorResult], tuple[str, ...]]
    format_result: Callable[[list[tuple[str, float]]], ScoredTokens]


@dataclass(frozen=True)
class NbestRerankingInputs:
    """N-best 再採点の実行に必要な依存と入力を束ねる。"""

    decoder: NemoDecoder
    dictionary: ProperNounDictionary
    post_processor: RecognizerPostProcessor
    config: ProperNounNbestRerankingConfig
    logger: Logger


def _skipped_decision(
    reason: str, extra: dict[str, object] | None = None
) -> RedecodeDecision:
    trace: dict[str, object] = {
        "enabled": True,
        "adopted": False,
        "decision_reason": reason,
    }
    if extra:
        trace.update(extra)
    return RedecodeDecision(
        trace=trace,
        adopted=False,
        selected_result=[],
        decision_reason=reason,
    )


def _evaluate_context_biasing(
    biasing_result: ScoredTokens,
    post_process_result: RecognizerPostProcessorResult,
    config: ProperNounContextBiasingConfig,
    key_phrases: tuple[str, ...],
    elapsed_seconds: float,
) -> RedecodeDecision:
    baseline_text = post_process_result.corrected_text
    biasing_text = result_text(biasing_result)
    resolved_candidates = resolve_deferred_candidates(
        biasing_text=biasing_text,
        post_process_result=post_process_result,
    )
    # 曖昧候補を実際に解決でき、かつ baseline と異なる場合だけ結果を採用する。
    adopted = bool(resolved_candidates) and biasing_text != baseline_text
    selected_result = (
        list(biasing_result) if adopted else list(post_process_result.corrected_result)
    )
    if adopted:
        decision_reason = "resolved_deferred_candidates_from_context_biasing"
    elif not resolved_candidates:
        decision_reason = "context_biasing_did_not_resolve_deferred_candidates"
    elif biasing_text == baseline_text:
        decision_reason = "context_biasing_matched_baseline_text"
    else:
        decision_reason = "kept_baseline_after_context_biasing_compare"

    trace: dict[str, object] = {
        "enabled": True,
        "strategy": config.strategy,
        "beam_size": config.beam_size,
        "boosting_tree_alpha": config.boosting_tree_alpha,
        "key_phrases": list(key_phrases),
        "elapsed_seconds": elapsed_seconds,
        "biasing_result": list(biasing_result),
        "biasing_text": biasing_text,
        "baseline_text": baseline_text,
        "resolved_candidates": resolved_candidates,
        "adopted": adopted,
        "selected_text": biasing_text if adopted else baseline_text,
        "selected_result": selected_result,
        "decision_reason": decision_reason,
    }
    return RedecodeDecision(
        trace=trace,
        adopted=adopted,
        selected_result=selected_result,
        decision_reason=decision_reason,
    )


def run_confirmed_context_biasing(
    inputs: ContextBiasingInputs,
    encoded: EncodedAudio,
    post_process_result: RecognizerPostProcessorResult,
    tracker: RedecodeTracker,
) -> RedecodeDecision | None:
    """辞書語を key phrase に使って再デコードし、曖昧語が解けるか確認する。"""
    if not inputs.config.enabled:
        return None
    if not inputs.dictionary.entries:
        return _skipped_decision("dictionary_unavailable")
    if not post_process_result.deferred_matches:
        return _skipped_decision("no_deferred_candidates_for_context_biasing")

    key_phrases = inputs.select_phrases(post_process_result)
    if not key_phrases:
        return _skipped_decision("empty_key_phrases")

    start_t = perf_counter()
    tracker.executed = True
    try:
        biasing_candidates = inputs.decoder.decode_candidates(
            encoded,
            DecodingOverride(
                strategy=inputs.config.strategy,
                beam_size=inputs.config.beam_size,
                boosting_phrases=key_phrases,
                boosting_tree_alpha=inputs.config.boosting_tree_alpha,
                # confirmed 後の救済 decode は機能優先だが、malsd_batch の既定 CUDA graph
                # と競合すると後続の通常推論まで巻き込んで壊れるため安全側へ倒す。
                allow_cuda_graphs=False,
            ),
        )
        # 各仮説は全文の候補で、文脈補強では先頭の一文だけを比較する。
        biasing_result = inputs.format_result(biasing_candidates[:1])
    except Exception as exc:
        # traceback の行情報は保ち、失敗した再デコードのテンソル参照を外す。
        clear_frames(exc.__traceback__)
        del encoded
        inputs.logger.warning("Proper noun context biasing failed.", exc_info=True)
        return RedecodeDecision(
            trace={
                "enabled": True,
                "adopted": False,
                "decision_reason": "biasing_decode_failed",
                "error": repr(exc),
            },
            adopted=False,
            selected_result=[],
            decision_reason="biasing_decode_failed",
            failed=True,
        )

    return _evaluate_context_biasing(
        biasing_result,
        post_process_result,
        inputs.config,
        key_phrases,
        perf_counter() - start_t,
    )


def _evaluate_nbest_candidates(
    nbest_result: tuple[tuple[str, float], ...],
    post_process_result: RecognizerPostProcessorResult,
    current_result: ScoredTokens,
    inputs: NbestRerankingInputs,
    elapsed_seconds: float,
) -> RedecodeDecision:
    candidate_traces = score_nbest_candidates(
        post_processor=inputs.post_processor,
        beam_size=inputs.config.beam_size,
        nbest_result=nbest_result,
        post_process_result=post_process_result,
    )
    raw_baseline = build_candidate_trace(
        candidate_result=post_process_result.raw_result,
        raw_text=post_process_result.raw_text,
        post_process_result=post_process_result,
    )
    current_baseline = build_candidate_trace(
        candidate_result=current_result,
        raw_text=result_text(current_result),
        post_process_result=post_process_result,
    )
    selected = (
        max(candidate_traces, key=lambda candidate: candidate["total_score"])
        if candidate_traces
        else None
    )
    # 曖昧語解決を最優先条件にし、単に model score が高いだけでは置き換えない。
    adopted = (
        selected is not None
        and selected["deferred_resolved_count"] > 0
        and selected["corrected_text"] != current_baseline["corrected_text"]
        and selected["total_score"] > current_baseline["total_score"]
    )
    selected_result: list[tuple[str, float | None]] = (
        selected["selected_result"]
        if adopted and selected is not None
        else list(current_result)
    )
    if adopted:
        decision_reason = "resolved_deferred_candidates_from_nbest_reranking"
    elif not candidate_traces:
        decision_reason = "nbest_candidates_empty"
    elif selected is not None and selected["deferred_resolved_count"] <= 0:
        decision_reason = "nbest_reranking_did_not_resolve_deferred_candidates"
    elif (
        selected is not None
        and selected["corrected_text"] == current_baseline["corrected_text"]
    ):
        decision_reason = "nbest_reranking_matched_baseline_text"
    else:
        decision_reason = "kept_baseline_after_nbest_reranking"

    trace: dict[str, object] = {
        "enabled": True,
        "strategy": inputs.config.strategy,
        "beam_size": inputs.config.beam_size,
        "score_note": (
            "model_score is NeMo beam search score; larger is better, but it is not a probability"
        ),
        "elapsed_seconds": elapsed_seconds,
        "raw_baseline_candidate": raw_baseline,
        "current_baseline_candidate": current_baseline,
        "ranked_candidates": candidate_traces,
        "selected_candidate": selected,
        "adopted": adopted,
        "selected_text": result_text(tuple(selected_result)),
        "selected_result": selected_result,
        "decision_reason": decision_reason,
    }
    return RedecodeDecision(
        trace=trace,
        adopted=adopted,
        selected_result=selected_result,
        decision_reason=decision_reason,
    )


def run_confirmed_nbest_reranking(
    inputs: NbestRerankingInputs,
    encoded: EncodedAudio,
    post_process_result: RecognizerPostProcessorResult,
    current_result: ScoredTokens,
    current_decode_path: str,
    tracker: RedecodeTracker,
) -> RedecodeDecision | None:
    """N-best 候補群を辞書観点で再採点し、baseline より良い候補があれば採用する。"""
    if not inputs.config.enabled:
        return None
    if not inputs.dictionary.entries:
        return _skipped_decision("dictionary_unavailable")
    meta: dict[str, object] = {
        "strategy": inputs.config.strategy,
        "beam_size": inputs.config.beam_size,
    }
    if not post_process_result.deferred_matches:
        return _skipped_decision("no_deferred_candidates_for_nbest_reranking", meta)
    if current_decode_path == "context_biasing":
        return _skipped_decision("context_biasing_already_adopted", meta)

    start_t = perf_counter()
    tracker.executed = True
    try:
        nbest_result = inputs.decoder.decode_candidates(
            encoded,
            DecodingOverride(
                strategy=inputs.config.strategy,
                beam_size=inputs.config.beam_size,
            ),
        )
    except Exception as exc:
        clear_frames(exc.__traceback__)
        del encoded
        inputs.logger.warning("Proper noun N-best reranking failed.", exc_info=True)
        return RedecodeDecision(
            trace={
                "enabled": True,
                "strategy": inputs.config.strategy,
                "beam_size": inputs.config.beam_size,
                "adopted": False,
                "decision_reason": "nbest_decode_failed",
                "error": repr(exc),
            },
            adopted=False,
            selected_result=[],
            decision_reason="nbest_decode_failed",
            failed=True,
        )

    return _evaluate_nbest_candidates(
        tuple(nbest_result),
        post_process_result,
        current_result,
        inputs,
        perf_counter() - start_t,
    )
