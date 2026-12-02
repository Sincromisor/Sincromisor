"""保留した読みと前後の語を基準に、復号候補の採否に使う点数と記録を作る。"""

from typing import Any

from sincro_recognizer.recognizer_post_processor import (
    RecognizerPostProcessor,
    RecognizerPostProcessorResult,
)


def score_nbest_candidates(
    *,
    post_processor: RecognizerPostProcessor,
    beam_size: int,
    nbest_result: tuple[tuple[str, float], ...],
    post_process_result: RecognizerPostProcessorResult,
) -> list[dict[str, Any]]:
    """N-best 各候補を、辞書解決数と文脈一致度で再スコアリングする。"""
    candidate_traces: list[dict[str, Any]] = []
    for rank, (candidate_text, model_score) in enumerate(nbest_result, start=1):
        if candidate_text == "</s>":
            continue

        # 候補ごとに一度 post process を通し、曖昧語以外の補正条件は baseline と揃える。
        candidate_post_process = post_processor.apply([(candidate_text, model_score)])
        resolved_candidates = resolve_deferred_candidates(
            biasing_text=candidate_post_process.corrected_text,
            post_process_result=post_process_result,
        )
        priority_score = sum(
            resolved_candidate["priority"] for resolved_candidate in resolved_candidates
        )
        context_score = sum(
            resolved_candidate["context_score"]
            for resolved_candidate in resolved_candidates
        )
        dictionary_match_count = len(candidate_post_process.matches)

        # 固有名詞解決を最優先にしつつ、僅差のときだけ model score と rank で整列する。
        total_score = (
            float(len(resolved_candidates) * 1000)
            + float(priority_score * 10)
            + float(context_score * 2)
            + float(dictionary_match_count)
            + float((beam_size - rank + 1) * 0.1)
            + float(model_score * 0.01)
        )
        candidate_traces.append(
            {
                "rank": rank,
                "raw_text": candidate_text,
                "corrected_text": candidate_post_process.corrected_text,
                "model_score": model_score,
                "dictionary_match_count": dictionary_match_count,
                "deferred_resolved_count": len(resolved_candidates),
                "priority_score": priority_score,
                "context_score": context_score,
                "total_score": total_score,
                "resolved_candidates": resolved_candidates,
                "selected_result": list(candidate_post_process.corrected_result),
            }
        )

    candidate_traces.sort(key=lambda candidate: candidate["total_score"], reverse=True)
    for rank, candidate_trace in enumerate(candidate_traces, start=1):
        candidate_trace["rerank_position"] = rank
    return candidate_traces


def build_candidate_trace(
    *,
    candidate_result: tuple[tuple[str, float | None], ...],
    raw_text: str,
    post_process_result: RecognizerPostProcessorResult,
) -> dict[str, Any]:
    """baseline 候補も N-best 候補と同じ尺度で比較できるよう trace 化する。"""
    baseline_text = result_text(candidate_result)
    baseline_score = _primary_score(candidate_result)
    resolved_candidates = resolve_deferred_candidates(
        biasing_text=baseline_text,
        post_process_result=post_process_result,
    )
    return {
        "raw_text": raw_text,
        "corrected_text": baseline_text,
        "model_score": baseline_score,
        "dictionary_match_count": len(post_process_result.matches),
        "deferred_resolved_count": len(resolved_candidates),
        "priority_score": sum(
            resolved_candidate["priority"] for resolved_candidate in resolved_candidates
        ),
        "context_score": sum(
            resolved_candidate["context_score"]
            for resolved_candidate in resolved_candidates
        ),
        "total_score": float(len(resolved_candidates) * 1000)
        + float(
            sum(
                resolved_candidate["priority"]
                for resolved_candidate in resolved_candidates
            )
            * 10
        )
        + float(
            sum(
                resolved_candidate["context_score"]
                for resolved_candidate in resolved_candidates
            )
            * 2
        )
        + float(len(post_process_result.matches))
        + float(baseline_score * 0.01),
        "resolved_candidates": resolved_candidates,
        "selected_result": list(candidate_result),
    }


def resolve_deferred_candidates(
    *,
    biasing_text: str,
    post_process_result: RecognizerPostProcessorResult,
) -> list[dict[str, Any]]:
    """再デコード結果の文面から、どの曖昧候補が一意に現れたかを抽出する。"""
    resolved_candidates: list[dict[str, Any]] = []
    for deferred_match in post_process_result.deferred_matches:
        matched_candidates = [
            candidate
            for candidate in deferred_match.candidates
            if candidate.surface in biasing_text
        ]
        if len(matched_candidates) != 1:
            continue
        candidate = matched_candidates[0]
        # 前後文脈語も同じ文面に現れていれば、より自然な解決として加点する。
        context_score = sum(
            1
            for surface in (
                *deferred_match.context_hint.left_surfaces,
                *deferred_match.context_hint.right_surfaces,
            )
            if surface and surface in biasing_text
        )
        resolved_candidates.append(
            {
                "normalized_yomi": deferred_match.normalized_yomi,
                "surface": candidate.surface,
                "priority": candidate.priority,
                "reason": deferred_match.reason,
                "start_index": deferred_match.start_index,
                "end_index": deferred_match.end_index,
                "context_score": context_score,
            }
        )
    return resolved_candidates


def result_text(result: tuple[tuple[str, float | None], ...]) -> str:
    """候補列から終端記号を除いたテキストを得る。"""
    return "".join(text for text, _score in result if text != "</s>")


def _primary_score(result: tuple[tuple[str, float | None], ...]) -> float:
    """候補列の先頭実テキストの score を代表値として取り出す。"""
    for text, score in result:
        if text != "</s>":
            if score is None:
                raise ValueError("NeMo reranking requires numeric model scores")
            return float(score)
    return 0.0
