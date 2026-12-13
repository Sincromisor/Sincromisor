"""Mecari解析・発音調整・VOICEVOX音素長/音高取得・標準代替を統合するバックエンド。

処理経路は次の順序で実行し、失敗の種類によって標準解析への代替と上流障害を切り分ける。
1. 辞書優先置換と数値・記号調整（原文は保持したまま読み上げ用テキストを生成）
2. Mecari常駐ワーカーによる発音・アクセント予測
3. モーラ単位のアクセント句変換・無声化・AquesTalk風記法生成
4. VOICEVOX `/accent_phrases?is_kana=true` と既定サンプリング周波数取得による完全クエリ組立て

解析・変換不能（発音モーラ不在、未知発音、記法不正等の4xx応答を含む）は原文のまま
標準 `/audio_query` へ代替し、`fallback=True` で応答ヘッダーへ明示する。
一方、VOICEVOX自体の障害（接続失敗・タイムアウト・5xx・不正応答）は代替せずそのまま
呼び出し元へ返し、障害中のVOICEVOXへ `/audio_query` を重複送信しない。
"""

import logging
import threading
from dataclasses import dataclass
from typing import Protocol

from .analyzer import (
    STANDARD_ANALYZER_MODE,
    STANDARD_ANALYZER_VERSION,
    AnalysisResult,
    AnalyzerNotReadyError,
    AnalyzerStatus,
    AnalyzerUnavailableError,
)
from .kana_converter import (
    MECARI_QUERY_CONVERTER_VERSION,
    ConvertedKanaPlan,
    MecariConversionError,
    build_voicevox_query,
    convert_mecari_to_kana,
)
from .mecari.models import MecariAnalysisResult
from .mecari.runtime import (
    MecariModelLoadError,
    MecariUnanalyzableError,
    MecariWorkerError,
)
from .reading_dictionary import ReadingDictionary
from .text_normalizer import (
    NORMALIZATION_RULES_VERSION,
    ReadingPreparationResult,
    prepare_reading_text,
)
from .voicevox_client import VoiceVoxProtocolError, VoiceVoxQueryClient

# Mecari解析の方式識別子。
MECARI_ANALYZER_MODE = "mecari"


class MecariAnalyzerRuntime(Protocol):
    """MecariQueryAnalyzerが依存するMecari実行系の最小境界。"""

    @property
    def is_ready(self) -> bool:
        """モデル読込みを完了し解析可能か返す。"""
        ...

    def start(self) -> None:
        """モデルを検証・読込みし、解析可能な状態にする。"""
        ...

    def analyze(self, text: str) -> MecariAnalysisResult:
        """1文を解析してトークン・発音・アクセント・休止を返す。"""
        ...

    def close(self) -> None:
        """所有する常駐ワーカー資源を解放する。"""
        ...


@dataclass(frozen=True, slots=True)
class MecariQueryPlan:
    """1文に対する前処理・Mecari予測・AquesTalk風記法変換の中間結果。

    品質比較や単体試験で、辞書・調整規則が作用した区間とMecari単独予測の寄与を
    切り分けて検証するために公開する。
    """

    preparation: ReadingPreparationResult
    mecari_result: MecariAnalysisResult
    kana_plan: ConvertedKanaPlan


def _sanitize_version_token(value: str) -> str:
    """版識別子に埋め込む値をHTTPヘッダー・キャッシュキー安全なASCII文字へ揃える。"""
    cleaned = "".join(
        ch if ch.isascii() and (ch.isalnum() or ch in "._-") else "_"
        for ch in value.strip()
    )
    return cleaned or "unknown"


def build_mecari_analyzer_version(
    *,
    model_version: str,
    model_digest: str,
    rules_enabled: bool,
    dictionary_fingerprint: str,
    converter_version: str = MECARI_QUERY_CONVERTER_VERSION,
    rules_version: str = NORMALIZATION_RULES_VERSION,
) -> str:
    """方式・変換版・モデル版/ダイジェスト・調整規則・辞書から決定的な版識別子を作る。"""
    mode_tok = MECARI_ANALYZER_MODE
    conv_tok = _sanitize_version_token(converter_version)
    model_tok = _sanitize_version_token(model_version)
    digest_tok = _sanitize_version_token(model_digest[:12])
    rules_tok = _sanitize_version_token(rules_version) if rules_enabled else "off"
    dict_tok = _sanitize_version_token(dictionary_fingerprint)
    return (
        f"{mode_tok}-{conv_tok}-m_{model_tok}_{digest_tok}-r_{rules_tok}-d_{dict_tok}"
    )


class MecariQueryAnalyzer:
    """Mecari解析とVOICEVOX `/accent_phrases?is_kana=true` でVoiceVoxQueryを返すバックエンド。

    `runtime` と `client` の所有権を持ち、`close()` で両方と起動待機スレッドを回収する。
    起動直後はモデル読込み完了まで `ready=False`（HTTP 503）を返し、読込み完了後に
    `ready=True` へ遷移する。
    """

    def __init__(
        self,
        *,
        runtime: MecariAnalyzerRuntime,
        client: VoiceVoxQueryClient,
        model_version: str,
        model_digest: str,
        dictionary: ReadingDictionary | None = None,
        enable_normalization_rules: bool = True,
        converter_version: str = MECARI_QUERY_CONVERTER_VERSION,
        rules_version: str = NORMALIZATION_RULES_VERSION,
        standard_version: str = STANDARD_ANALYZER_VERSION,
    ) -> None:
        """実行系・VOICEVOXクライアント・辞書・調整規則設定から解析バックエンドを初期化する。"""
        if not standard_version.strip():
            raise ValueError("standard_version must not be blank.")
        self._runtime = runtime
        self._client = client
        self._dictionary = (
            dictionary if dictionary is not None else ReadingDictionary.empty()
        )
        self._enable_normalization_rules = enable_normalization_rules
        self._standard_version = standard_version
        self._version = build_mecari_analyzer_version(
            model_version=model_version,
            model_digest=model_digest,
            rules_enabled=enable_normalization_rules,
            dictionary_fingerprint=self._dictionary.fingerprint,
            converter_version=converter_version,
            rules_version=rules_version,
        )
        self._logger = logging.getLogger("sincro.MecariQueryAnalyzer")
        self._state_lock = threading.Lock()
        self._initialized = runtime.is_ready
        self._closed = False
        self._startup_thread: threading.Thread | None = None

    @property
    def analyzer_version(self) -> str:
        """準備完了時に公開するキャッシュ参照用の版識別子を返す。"""
        return self._version

    def start(self) -> None:
        """モデルを同期で読込み、解析可能な状態へ遷移させる。

        Raises:
            MecariModelLoadError: モデルやワーカーの検証・起動に失敗した場合。
            AnalyzerUnavailableError: すでにclose済みの場合。
        """
        with self._state_lock:
            if self._closed:
                raise AnalyzerUnavailableError("MecariQueryAnalyzer is closed.")
        self._runtime.start()
        with self._state_lock:
            if self._closed:
                return
            self._initialized = True

    def start_async(self) -> None:
        """HTTPサーバーの起動を止めずにバックグラウンドでモデル読込みを開始する。

        読込み完了前および読込み失敗時は `status()` が `ready=False`（HTTP 503）を維持する。
        """
        with self._state_lock:
            if self._closed or self._initialized or self._startup_thread is not None:
                return

            def _run_startup() -> None:
                try:
                    self.start()
                except (
                    MecariModelLoadError,
                    MecariWorkerError,
                    AnalyzerUnavailableError,
                ) as error:
                    self._logger.error(
                        {
                            "event": "mecari_startup_failed",
                            "reason": type(error).__name__,
                        }
                    )
                except Exception as error:  # noqa: BLE001  # reason: バックグラウンド起動失敗で未捕捉スレッド例外を残さず503維持を観測可能にする。
                    self._logger.error(
                        {
                            "event": "mecari_startup_failed",
                            "reason": type(error).__name__,
                        }
                    )

            thread = threading.Thread(
                target=_run_startup,
                name="mecari-analyzer-startup",
                daemon=True,
            )
            self._startup_thread = thread
            thread.start()

    def status(self) -> AnalyzerStatus:
        """現在のモデル準備状態を返す。未準備時は版識別子をNoneにして503対象とする。"""
        with self._state_lock:
            closed = self._closed
            initialized = self._initialized
        ready = not closed and initialized and self._runtime.is_ready
        return AnalyzerStatus(
            worker_type="JapaneseAnalyzer",
            ready=ready,
            analyzer_mode=MECARI_ANALYZER_MODE,
            analyzer_version=self._version if ready else None,
        )

    def plan(self, text: str) -> MecariQueryPlan:
        """1文に対して前処理・Mecari予測・AquesTalk風記法変換までを実行して返す。

        Raises:
            MecariModelLoadError: ワーカー再起動時のモデル読込みに失敗した場合。
            MecariUnanalyzableError: 入力がMecariの解析制約を満たさない場合。
            MecariWorkerError: ワーカー異常終了や時間切れが起きた場合。
            MecariConversionError: Mecari出力をAquesTalk風記法へ変換できない場合。
        """
        preparation = prepare_reading_text(
            text,
            dictionary=self._dictionary,
            enable_normalization_rules=self._enable_normalization_rules,
        )
        mecari_result = self._runtime.analyze(preparation.reading_text)
        kana_plan = convert_mecari_to_kana(mecari_result)
        return MecariQueryPlan(
            preparation=preparation,
            mecari_result=mecari_result,
            kana_plan=kana_plan,
        )

    def _fallback_to_standard(
        self,
        *,
        text: str,
        style_id: int,
        reason: str,
        upstream_status: int | None = None,
    ) -> AnalysisResult:
        """解析・変換不能時だけ原文のままVOICEVOX標準 `/audio_query` へ代替する。"""
        fields: dict[str, object] = {
            "event": "audio_query_fallback",
            "fallback_reason": reason,
            "style_id": style_id,
            "text_length": len(text),
        }
        if upstream_status is not None:
            fields["upstream_status"] = upstream_status
        self._logger.warning(fields)
        query = self._client.audio_query(text=text, style_id=style_id)
        return AnalysisResult(
            query=query,
            analyzer_mode=STANDARD_ANALYZER_MODE,
            analyzer_version=self._standard_version,
            fallback=True,
        )

    def analyze(self, text: str, style_id: int) -> AnalysisResult:
        """Mecariで発音・アクセントを生成し、VOICEVOXで音素長と音高を補完したクエリを返す。

        Raises:
            AnalyzerNotReadyError: モデルの初期準備が完了していない場合。
            AnalyzerUnavailableError: クローズ済み、またはモデル読込み失敗で利用不能な場合。
            VoiceVoxClientError: VOICEVOX自体の障害（接続失敗・タイムアウト・5xx・不正応答）の場合。
        """
        with self._state_lock:
            if self._closed:
                raise AnalyzerUnavailableError("MecariQueryAnalyzer is closed.")
            if not self._initialized:
                raise AnalyzerNotReadyError("Mecari analyzer model is not ready.")

        try:
            plan = self.plan(text)
        except MecariModelLoadError as error:
            raise AnalyzerUnavailableError(
                "Mecari model could not be loaded."
            ) from error
        except MecariUnanalyzableError:
            return self._fallback_to_standard(
                text=text,
                style_id=style_id,
                reason="mecari_unanalyzable",
            )
        except MecariWorkerError:
            return self._fallback_to_standard(
                text=text,
                style_id=style_id,
                reason="mecari_worker_error",
            )
        except MecariConversionError as error:
            return self._fallback_to_standard(
                text=text,
                style_id=style_id,
                reason=error.reason,
            )

        try:
            phrases, sampling_rate = self._client.accent_phrases_and_sampling_rate(
                text=plan.kana_plan.kana,
                style_id=style_id,
                is_kana=True,
            )
        except VoiceVoxProtocolError as error:
            # /accent_phrasesの4xx（AquesTalk記法不正等）は変換不能として標準解析へ代替する。
            # 5xxや3xxはVOICEVOX側の異常であり、重複要求を避けるため代替せず上流障害として返す。
            if 400 <= error.status_code < 500:
                return self._fallback_to_standard(
                    text=text,
                    style_id=style_id,
                    reason="accent_phrases_4xx",
                    upstream_status=error.status_code,
                )
            raise

        query = build_voicevox_query(phrases, output_sampling_rate=sampling_rate)
        return AnalysisResult(
            query=query,
            analyzer_mode=MECARI_ANALYZER_MODE,
            analyzer_version=self._version,
            fallback=False,
            dictionary_applied_count=plan.preparation.dictionary_applied_count,
            normalization_applied_count=plan.preparation.normalization_applied_count,
        )

    def close(self) -> None:
        """起動スレッド・Mecariワーカー・VOICEVOXクライアントをすべて安全に閉じる。"""
        with self._state_lock:
            self._closed = True
            self._initialized = False
            startup_thread = self._startup_thread
            self._startup_thread = None

        self._runtime.close()
        self._client.close()
        if startup_thread is not None and startup_thread.is_alive():
            startup_thread.join(timeout=2.0)
