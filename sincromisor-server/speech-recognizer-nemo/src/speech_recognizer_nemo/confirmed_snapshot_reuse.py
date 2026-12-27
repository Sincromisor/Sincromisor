"""確定スナップショット再利用時の辞書補正・再デコード調停とスキップ trace 構築。

`ConfirmedRecognitionWorker` からスナップショット再利用の補正経路を分離し、
通常確定と同一の辞書補正・文脈補強・N-best 結果および trace 構造を保証する。
"""

from collections.abc import Callable
from dataclasses import dataclass
from logging import Logger
from time import perf_counter
from traceback import clear_frames

from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import (
    RecognizerPostProcessor,
    RecognizerPostProcessorResult,
)

from .confirmed_redecode import (
    ContextBiasingInputs,
    NbestRerankingInputs,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
    RedecodeTracker,
    run_confirmed_context_biasing,
    run_confirmed_nbest_reranking,
)
from .confirmed_tail_cache import (
    ConfirmedTailSnapshot,
    CpuEncodedAudio,
    ExecutionDiagnostics,
    build_pcm_digest,
    detach_encoded_to_cpu,
    restore_encoded_to_device,
)
from .nemo_decoder import EncodedAudio, NemoDecoder
from .recognition_log import log_recognition

type ScoredTokens = tuple[tuple[str, float | None], ...]


@dataclass(frozen=True)
class SnapshotReuseContext:
    """スナップショット再利用の補正・再デコードに必要なワーカー依存を束ねる。"""

    decoder: NemoDecoder
    logger: Logger
    log_conversation: bool
    dictionary: ProperNounDictionary
    post_processor: RecognizerPostProcessor
    context_biasing_config: ProperNounContextBiasingConfig
    nbest_reranking_config: ProperNounNbestRerankingConfig
    retry_after_bias_failure: bool
    ensure_on_cuda: Callable[[], bool]
    maybe_clear_cuda_cache: Callable[[bool, int, bool], None]
    build_postprocess_trace: Callable[
        [RecognizerPostProcessorResult], dict[str, object]
    ]
    select_phrases: Callable[[RecognizerPostProcessorResult], tuple[str, ...]]
    format_result: Callable[[list[tuple[str, float]]], ScoredTokens]
    fallback_recognize: Callable[
        [SpeechExtractorResult],
        tuple[SpeechRecognizerResult, dict[str, object] | None, ExecutionDiagnostics],
    ]


def run_redecode_stages(
    ctx: SnapshotReuseContext,
    *,
    sr_result: SpeechRecognizerResult,
    encoded: EncodedAudio,
    post_process_result: RecognizerPostProcessorResult,
    correction_trace: dict[str, object],
    redecode_tracker: RedecodeTracker,
) -> None:
    """文脈補強と N-best 再デコードを既存順序で適用し、trace と結果へ反映する。"""
    biasing = run_confirmed_context_biasing(
        ContextBiasingInputs(
            decoder=ctx.decoder,
            dictionary=ctx.dictionary,
            config=ctx.context_biasing_config,
            logger=ctx.logger,
            select_phrases=ctx.select_phrases,
            format_result=ctx.format_result,
        ),
        encoded,
        post_process_result,
        redecode_tracker,
    )
    if biasing is not None:
        correction_trace["context_biasing"] = biasing.trace
        if biasing.adopted:
            sr_result.result = list(biasing.selected_result)
            correction_trace["decode_path"] = "context_biasing"
        correction_trace["decision_reason"] = biasing.decision_reason
        if not ctx.retry_after_bias_failure and biasing.failed:
            return

    decode_path = str(correction_trace["decode_path"])
    nbest = run_confirmed_nbest_reranking(
        NbestRerankingInputs(
            decoder=ctx.decoder,
            dictionary=ctx.dictionary,
            post_processor=ctx.post_processor,
            config=ctx.nbest_reranking_config,
            logger=ctx.logger,
        ),
        encoded,
        post_process_result,
        tuple(sr_result.result),
        decode_path,
        redecode_tracker,
    )
    if nbest is not None:
        correction_trace["nbest_reranking"] = nbest.trace
        if nbest.adopted:
            sr_result.result = list(nbest.selected_result)
            correction_trace["decode_path"] = "nbest_rerank"
        correction_trace["decision_reason"] = nbest.decision_reason


def _record_skipped_redecode_traces(
    ctx: SnapshotReuseContext,
    correction_trace: dict[str, object],
) -> None:
    """再デコード不要時も通常確定経路と同じスキップ trace 構造を揃える。"""
    if ctx.context_biasing_config.enabled:
        reason = (
            "dictionary_unavailable"
            if not ctx.dictionary.entries
            else "no_deferred_candidates_for_context_biasing"
        )
        correction_trace["context_biasing"] = {
            "enabled": True,
            "adopted": False,
            "decision_reason": reason,
        }
        correction_trace["decision_reason"] = reason
    if ctx.nbest_reranking_config.enabled:
        reason = (
            "dictionary_unavailable"
            if not ctx.dictionary.entries
            else "no_deferred_candidates_for_nbest_reranking"
        )
        trace: dict[str, object] = {
            "enabled": True,
            "adopted": False,
            "decision_reason": reason,
        }
        if ctx.dictionary.entries:
            trace["strategy"] = ctx.nbest_reranking_config.strategy
            trace["beam_size"] = ctx.nbest_reranking_config.beam_size
        correction_trace["nbest_reranking"] = trace
        correction_trace["decision_reason"] = reason


def recognize_partial_snapshot(
    ctx: SnapshotReuseContext,
    spe_result: SpeechExtractorResult,
    *,
    keep_encoded_cpu: bool,
    from_preconfirm: bool,
) -> tuple[SpeechRecognizerResult, dict[str, object] | None, ConfirmedTailSnapshot]:
    """未確定発話を GPU 認識し、GPU テンソルを残さず確定再利用用スナップショットを構築する。"""
    start_t = perf_counter()
    encoded: EncodedAudio | None = None
    encoded_cpu = None
    try:
        ctx.ensure_on_cuda()
        encoded = ctx.decoder.encode(spe_result.voice)
        raw_result = ctx.decoder.decode_with_score(encoded)
        if keep_encoded_cpu:
            # 再デコード有効時だけ CPU へ切り離し、GPU テンソル参照を要求外へ持ち出さない。
            encoded_cpu = detach_encoded_to_cpu(encoded)
        sr_result = SpeechRecognizerResult(
            session_id=spe_result.session_id,
            speech_id=spe_result.speech_id,
            sequence_id=spe_result.sequence_id,
            start_at=spe_result.start_at,
            confirmed=False,
            result=raw_result,
        )
        snapshot = ConfirmedTailSnapshot(
            speech_id=spe_result.speech_id,
            sample_count=int(spe_result.voice.size),
            prefix_digest=build_pcm_digest(spe_result.voice),
            raw_result=tuple(raw_result),
            encoded_cpu=encoded_cpu,
            from_preconfirm=from_preconfirm,
        )
    except BaseException as error:
        clear_frames(error.__traceback__)
        raise
    finally:
        del encoded
    log_recognition(
        ctx.logger,
        sr_result,
        int(spe_result.voice.size),
        perf_counter() - start_t,
        log_conversation=ctx.log_conversation,
    )
    return sr_result, None, snapshot


def confirm_from_snapshot(
    ctx: SnapshotReuseContext,
    spe_result: SpeechExtractorResult,
    snapshot: ConfirmedTailSnapshot,
) -> tuple[SpeechRecognizerResult, dict[str, object] | None, ExecutionDiagnostics]:
    """直前の GPU 認識スナップショットを確定昇格し、再デコード必要時のみ一時転送する。"""
    start_t = perf_counter()
    sr_result = SpeechRecognizerResult(
        session_id=spe_result.session_id,
        speech_id=spe_result.speech_id,
        sequence_id=spe_result.sequence_id,
        start_at=spe_result.start_at,
        confirmed=True,
        result=list(snapshot.raw_result),
    )
    redecode_tracker = RedecodeTracker()
    correction_trace: dict[str, object] | None = None
    delegated_to_fallback = False
    try:
        if ctx.post_processor.enabled:
            try:
                post_process_result = ctx.post_processor.apply(sr_result.result)
            except Exception:
                ctx.logger.warning("Proper noun post process failed.", exc_info=True)
            else:
                needs_redecode = bool(
                    post_process_result.deferred_matches
                    and ctx.dictionary.entries
                    and (
                        ctx.context_biasing_config.enabled
                        or ctx.nbest_reranking_config.enabled
                    )
                )
                if needs_redecode and snapshot.encoded_cpu is None:
                    delegated_to_fallback = True
                    return ctx.fallback_recognize(spe_result)
                correction_trace = _apply_postprocess_with_redecode(
                    ctx,
                    sr_result=sr_result,
                    post_process_result=post_process_result,
                    encoded_cpu=snapshot.encoded_cpu if needs_redecode else None,
                    redecode_tracker=redecode_tracker,
                )
    finally:
        # 10 秒以上の長発話が再デコードなしの再利用で確定しても、
        # 暫定・先行認識で確保された未使用 CUDA 予約キャッシュを契約どおり回収する。
        if not delegated_to_fallback:
            ctx.maybe_clear_cuda_cache(
                True, int(spe_result.voice.size), redecode_tracker.executed
            )
    log_recognition(
        ctx.logger,
        sr_result,
        int(spe_result.voice.size),
        perf_counter() - start_t,
        log_conversation=ctx.log_conversation,
    )
    mode = "reused_redecode" if redecode_tracker.executed else "reused"
    return (
        sr_result,
        correction_trace,
        ExecutionDiagnostics(
            confirmed_reuse=mode,
            preconfirmed=snapshot.from_preconfirm,
            trimmed_samples=0,
        ),
    )


def _apply_postprocess_with_redecode(
    ctx: SnapshotReuseContext,
    *,
    sr_result: SpeechRecognizerResult,
    post_process_result: RecognizerPostProcessorResult,
    encoded_cpu: CpuEncodedAudio | None,
    redecode_tracker: RedecodeTracker,
) -> dict[str, object]:
    """表層補正を反映し、保留語がある場合だけ CPU 退避エンコードを一時復帰して再デコードする。"""
    correction_trace = ctx.build_postprocess_trace(post_process_result)
    if post_process_result.changed:
        sr_result.result = list(post_process_result.corrected_result)
    encoded: EncodedAudio | None = None
    try:
        if encoded_cpu is not None:
            ctx.ensure_on_cuda()
            device = getattr(ctx.decoder, "cuda_device", None)
            encoded = restore_encoded_to_device(encoded_cpu, device)
            run_redecode_stages(
                ctx,
                sr_result=sr_result,
                encoded=encoded,
                post_process_result=post_process_result,
                correction_trace=correction_trace,
                redecode_tracker=redecode_tracker,
            )
        else:
            _record_skipped_redecode_traces(ctx, correction_trace)
    except BaseException as error:
        clear_frames(error.__traceback__)
        raise
    finally:
        del encoded
    return correction_trace
