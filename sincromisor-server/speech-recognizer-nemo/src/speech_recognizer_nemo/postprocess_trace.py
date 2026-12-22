"""辞書後処理の照合結果と保留候補を保存用 trace 辞書へ整形する。"""

from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessorResult


def build_postprocess_trace(
    post_process_result: RecognizerPostProcessorResult,
) -> dict[str, object]:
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
                    "left_surfaces": list(deferred_match.context_hint.left_surfaces),
                    "right_surfaces": list(deferred_match.context_hint.right_surfaces),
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
