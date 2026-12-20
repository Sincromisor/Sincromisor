"""GPU 認識器の通常復号に辞書補正を適用し、確定時の保留語だけを再探索する。

文脈補強・N-best 再デコードと trace 構築は `confirmed_redecode` へ分離し、
本モジュールは共通認識フロー・CUDA キャッシュ回収・退避/復帰の計測ログを担う。
"""

from logging import Logger
from time import perf_counter
from traceback import clear_frames
from typing import Literal

import torch
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import (
    RecognizerPostProcessor,
    RecognizerPostProcessorResult,
)
from sincro_recognizer.recognizer_worker import RecognitionSession

from .confirmed_redecode import (
    ContextBiasingInputs,
    NbestRerankingInputs,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
    RedecodeTracker,
    run_confirmed_context_biasing,
    run_confirmed_nbest_reranking,
)
from .nemo_decoder import EncodedAudio, NemoDecoder
from .partial_session import PartialRecognitionConfig, PartialRecognitionSession
from .postprocess_trace import build_postprocess_trace
from .recognition_log import log_recognition

# 長い確定発話や再デコード後に予約キャッシュが居座るのを防ぐための回収しきい値。
# 通常の短い会話発話（数秒程度）で毎回 empty_cache() の同期負荷を掛けないよう
# 10 秒（16 kHz で 160,000 サンプル）を長発話の区切りとし、同居する LLM や音声翻訳へ
# 返還する実益がある 128 MiB 以上の未使用予約領域が残っている場合だけ解放する。
CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES = 16000 * 10
CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES = 128 * 1024 * 1024

__all__ = [
    "CUDA_CACHE_CLEAR_LONG_AUDIO_SAMPLES",
    "CUDA_CACHE_CLEAR_MIN_UNUSED_RESERVED_BYTES",
    "ConfirmedRecognitionWorker",
    "ProperNounContextBiasingConfig",
    "ProperNounNbestRerankingConfig",
]


class ConfirmedRecognitionWorker:
    """実行器の直列推論で符号化結果を共有し、採用した本文と判断記録を返す。"""

    # ReazonSpeech では補強の失敗後にも独立した N-best 探索を試す。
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
        """共有 GPU モデルで一要求を認識・補正する。派生クラスが本文スコア形式を確定する。"""
        return self._recognize(request)

    def new_session(self) -> RecognitionSession:
        """接続固有の暫定認識状態（throttled 間隔・CPU 逐次状態）を持つセッションを返す。"""
        return PartialRecognitionSession(self, self.partial_config)

    def close(self) -> None:
        """共有モデルの解放は実行器の終了に委ねる。"""

    @property
    def is_offloaded_to_cpu(self) -> bool:
        """共有 GPU モデルが現在 CPU へ退避中かを返す。"""
        return bool(getattr(self.s2t, "is_offloaded_to_cpu", False))

    def prewarm_on_cuda(self) -> bool:
        """CPU 退避中の共有 GPU モデルを推論前に先読みで CUDA へ復帰させる。"""
        return self._ensure_model_on_cuda()

    def _build_offload_log(
        self,
        action: Literal["offload_to_cpu", "restore_to_cuda"],
        started: float,
        outcome: Literal["success", "failed"],
    ) -> dict[str, object]:
        return {
            "event": "recognizer_model_offload",
            "action": action,
            "precision": getattr(self.s2t, "precision", "unknown"),
            "duration_ms": (perf_counter() - started) * 1000,
            "outcome": outcome,
        }

    def offload_to_cpu(self) -> bool:
        """アイドル時に共有 GPU モデルを CPU へ退避し、所要時間を構造化ログへ記録する。"""
        offload = getattr(self.s2t, "offload_to_cpu", None)
        if offload is None:
            return False
        started = perf_counter()
        try:
            offloaded = bool(offload())
        except Exception:
            self.logger.warning(
                self._build_offload_log("offload_to_cpu", started, "failed"),
                exc_info=True,
            )
            raise
        if offloaded:
            self.logger.info(
                self._build_offload_log("offload_to_cpu", started, "success")
            )
        return offloaded

    def _ensure_model_on_cuda(self) -> bool:
        """CPU 退避中のモデルを推論前に CUDA へ復帰し、所要時間を構造化ログへ記録する。"""
        ensure = getattr(self.s2t, "ensure_on_cuda", None)
        if ensure is None:
            return False
        started = perf_counter()
        try:
            restored = bool(ensure())
        except BaseException as error:
            clear_frames(error.__traceback__)
            self.logger.warning(
                self._build_offload_log("restore_to_cuda", started, "failed"),
                exc_info=True,
            )
            raise
        if restored:
            self.logger.info(
                self._build_offload_log("restore_to_cuda", started, "success")
            )
        return restored

    def _recognize(
        self,
        spe_result: SpeechExtractorResult,
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """音声を認識・補正し、GPU 参照を含まない結果と保存用補正情報を返す。"""
        start_t = perf_counter()
        # 暫定・確定とも一要求内だけで所有し、保存や次要求へ持ち越さない。
        encoded: EncodedAudio | None = None
        redecode_tracker = RedecodeTracker()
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
            # 例外を保持する Future やログへ、完了した推論フレームのテンソルを残さない。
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
        """長い確定発話や再デコード終了後に、未使用の CUDA 予約キャッシュを回収する。"""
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
        redecode_tracker: RedecodeTracker,
    ) -> dict[str, object] | None:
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
            sr_result.result = list(post_process_result.corrected_result)

        biasing = run_confirmed_context_biasing(
            ContextBiasingInputs(
                decoder=self.s2t,
                dictionary=self.proper_noun_dictionary,
                config=self.context_biasing_config,
                logger=self.logger,
                select_phrases=self._biasing_phrases,
                format_result=self._biasing_result,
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
            if not self.retry_after_bias_failure and biasing.failed:
                del encoded
                return correction_trace

        decode_path = str(correction_trace["decode_path"])
        nbest = run_confirmed_nbest_reranking(
            NbestRerankingInputs(
                decoder=self.s2t,
                dictionary=self.proper_noun_dictionary,
                post_processor=self.post_processor,
                config=self.nbest_reranking_config,
                logger=self.logger,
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

        # 失敗ログの traceback から辿れる呼出元フレームにもテンソルを残さない。
        del encoded
        return correction_trace

    def _build_postprocess_trace(
        self, post_process_result: RecognizerPostProcessorResult, /
    ) -> dict[str, object]:
        """補正内容と判断理由を JSON へ出しやすい trace 形式へ整形する。"""
        return build_postprocess_trace(post_process_result)

    def _biasing_phrases(
        self, corrected: RecognizerPostProcessorResult
    ) -> tuple[str, ...]:
        """ReazonSpeech の探索には辞書全体の表記を使う。"""
        return self.proper_noun_dictionary.surfaces_for_biasing()

    def _biasing_result(
        self, primary: list[tuple[str, float]]
    ) -> tuple[tuple[str, float | None], ...]:
        """ReazonSpeech では補強した先頭仮説の表記とスコアをそのまま比較する。"""
        return tuple(primary)
