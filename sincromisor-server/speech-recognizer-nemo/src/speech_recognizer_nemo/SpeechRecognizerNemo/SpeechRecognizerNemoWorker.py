"""ReazonSpeechの重みと辞書を読み込み、確定発話の補正を構成する。"""

import logging
from dataclasses import dataclass
from logging import Logger
from pathlib import Path

from sincro_config import SincromisorLoggerConfig
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer.proper_noun_dictionary import ProperNounDictionary
from sincro_recognizer.recognizer_post_processor import RecognizerPostProcessor

from ..confirmed_recognition import (
    ConfirmedRecognitionWorker,
    ProperNounContextBiasingConfig,
    ProperNounNbestRerankingConfig,
)
from ..nemo_decoder import RecognizerPrecision
from ..partial_session import PartialRecognitionConfig
from .SpeechRecognizerNemo import SpeechRecognizerNemo


@dataclass(frozen=True)
class ProperNounDictionaryAvailability:
    """辞書の利用可否と、その理由をログ用に保持する。"""

    available: bool
    reason_code: str
    detail: str


class SpeechRecognizerNemoWorker(ConfirmedRecognitionWorker):
    """共有モデルの音声認識と固有名詞補正を担い、保存情報を呼出元へ返す。"""

    def __init__(
        self,
        proper_noun_enable: bool = False,
        proper_noun_dict_path: str | None = None,
        proper_noun_context_biasing_enable: bool = False,
        proper_noun_context_biasing_beam_size: int = 4,
        proper_noun_nbest_enable: bool = False,
        proper_noun_nbest_beam_size: int = 4,
        *,
        precision: RecognizerPrecision = "bf16",
        partial_config: PartialRecognitionConfig | None = None,
    ) -> None:
        # 認識本体と辞書系機能を初期化し、機能ごとの有効/無効をここで確定する。
        self.logger: Logger = logging.getLogger("sincro." + self.__class__.__name__)
        self.log_conversation = SincromisorLoggerConfig.conversation_enabled()
        self.s2t = SpeechRecognizerNemo(precision=precision)
        self.partial_config = partial_config or PartialRecognitionConfig()
        (
            self.proper_noun_dictionary,
            self.proper_noun_dictionary_availability,
        ) = self.__load_proper_noun_dictionary(
            proper_noun_enable=proper_noun_enable,
            proper_noun_dict_path=proper_noun_dict_path,
        )
        self.post_processor = RecognizerPostProcessor(self.proper_noun_dictionary)
        self.context_biasing_config = ProperNounContextBiasingConfig(
            enabled=proper_noun_context_biasing_enable,
            beam_size=max(1, int(proper_noun_context_biasing_beam_size)),
        )
        self.nbest_reranking_config = ProperNounNbestRerankingConfig(
            enabled=proper_noun_nbest_enable,
            beam_size=max(1, int(proper_noun_nbest_beam_size)),
        )
        if proper_noun_enable and not self.post_processor.enabled:
            self.logger.warning(
                "Proper noun post processor is disabled because tokenizer is unavailable.",
            )
        self.__log_proper_noun_feature_guards()
        self.logger.info("SpeechRecognizerWorker is initialized.")

    def recognize(
        self, spe_result: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        """通常復号と必要な辞書補正を実行し、ReazonSpeechの本文スコアを返す。"""
        return self._recognize(spe_result)

    def __load_proper_noun_dictionary(
        self,
        *,
        proper_noun_enable: bool,
        proper_noun_dict_path: str | None,
    ) -> tuple[ProperNounDictionary, ProperNounDictionaryAvailability]:
        """辞書設定を安全に読み込み、失敗時は空辞書へフォールバックする。"""
        if not proper_noun_enable:
            detail = "disabled by config: SINCRO_RECOGNIZER_PROPER_NOUN_ENABLE=false"
            self.logger.info("Proper noun dictionary is unavailable (%s).", detail)
            return (
                ProperNounDictionary.empty(),
                ProperNounDictionaryAvailability(
                    available=False,
                    reason_code="disabled_by_config",
                    detail=detail,
                ),
            )
        if not proper_noun_dict_path:
            detail = (
                "dictionary path is not set: "
                "SINCRO_RECOGNIZER_PROPER_NOUN_DICT_PATH is empty"
            )
            self.logger.warning(
                "Proper noun dictionary is unavailable (%s).",
                detail,
            )
            return (
                ProperNounDictionary.empty(),
                ProperNounDictionaryAvailability(
                    available=False,
                    reason_code="dict_path_not_set",
                    detail=detail,
                ),
            )

        csv_path = Path(proper_noun_dict_path)
        if not csv_path.exists():
            detail = f"dictionary file does not exist: path={csv_path}"
            self.logger.warning(
                "Proper noun dictionary is unavailable (%s).",
                detail,
            )
            return (
                ProperNounDictionary.empty(),
                ProperNounDictionaryAvailability(
                    available=False,
                    reason_code="dict_file_not_found",
                    detail=detail,
                ),
            )
        if not csv_path.is_file():
            detail = f"dictionary path is not a file: path={csv_path}"
            self.logger.warning(
                "Proper noun dictionary is unavailable (%s).",
                detail,
            )
            return (
                ProperNounDictionary.empty(),
                ProperNounDictionaryAvailability(
                    available=False,
                    reason_code="dict_path_not_file",
                    detail=detail,
                ),
            )

        try:
            dictionary = ProperNounDictionary.load_from_csv_with_logger(
                csv_path=proper_noun_dict_path,
                logger=self.logger,
            )
            if not dictionary.entries:
                detail = f"dictionary loaded but contains no enabled entries: path={csv_path}"
                self.logger.warning(
                    "Proper noun dictionary is unavailable (%s).",
                    detail,
                )
                return (
                    dictionary,
                    ProperNounDictionaryAvailability(
                        available=False,
                        reason_code="dict_has_no_enabled_entries",
                        detail=detail,
                    ),
                )
            return (
                dictionary,
                ProperNounDictionaryAvailability(
                    available=True,
                    reason_code="loaded",
                    detail=f"dictionary loaded successfully: path={csv_path}",
                ),
            )
        except Exception as exc:
            self.logger.warning(
                "Proper noun dictionary load failed: path=%s reason=%s",
                csv_path,
                self.__classify_dictionary_load_exception(exc),
                exc_info=True,
            )
            return (
                ProperNounDictionary.empty(),
                ProperNounDictionaryAvailability(
                    available=False,
                    reason_code="dict_load_failed",
                    detail=(
                        f"{self.__classify_dictionary_load_exception(exc)}: "
                        f"path={csv_path}"
                    ),
                ),
            )

    def __log_proper_noun_feature_guards(self) -> None:
        """辞書依存機能の設定矛盾を初期化時に明示する。"""
        if not self.proper_noun_dictionary_availability.available:
            detail = self.proper_noun_dictionary_availability.detail
            if self.context_biasing_config.enabled:
                self.logger.warning(
                    "Proper noun context biasing is enabled but dictionary is unavailable (%s).",
                    detail,
                )
            if self.nbest_reranking_config.enabled:
                self.logger.warning(
                    "Proper noun N-best reranking is enabled but dictionary is unavailable (%s).",
                    detail,
                )

    def __classify_dictionary_load_exception(self, exc: Exception) -> str:
        """ロード失敗をログで読みやすい理由へ畳み込む。"""
        if isinstance(exc, PermissionError):
            return "dictionary file is not readable (check directory/file permissions)"
        if isinstance(exc, FileNotFoundError):
            return "dictionary file not found"
        if isinstance(exc, ValueError):
            return f"invalid dictionary format ({exc})"
        return "unexpected dictionary load error"
