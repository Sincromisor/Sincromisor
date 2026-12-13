"""日本語解析バックエンドの契約とVOICEVOX標準解析の実装を提供する。"""

from dataclasses import dataclass
from threading import Lock
from typing import Protocol

from pydantic import BaseModel
from sincro_models.VoiceVoxQuery import VoiceVoxQuery

from .reading_dictionary import DICTIONARY_FINGERPRINT_NONE, ReadingDictionary
from .text_normalizer import NORMALIZATION_RULES_VERSION, prepare_reading_text
from .voicevox_client import VoiceVoxQueryClient

# VOICEVOX標準解析の方式識別子とキャッシュ参照用の版識別子。
# VOICEVOXの/versionはlatestを返すため、解析サービス側で明示的な版を管理する。
STANDARD_ANALYZER_MODE = "voicevox"
_STANDARD_BASE_VERSION = "voicevox-v1"


def _standard_version(rules_enabled: bool, fingerprint: str) -> str:
    """標準解析でも前処理の異なるクエリを同じ音声キャッシュに保存しない。"""
    rules = NORMALIZATION_RULES_VERSION if rules_enabled else "off"
    return f"{_STANDARD_BASE_VERSION}-r_{rules}-d_{fingerprint}"


# Mecariからの代替時は常に原文を送る。通常の標準解析とは代替ヘッダーで区別する。
STANDARD_ANALYZER_VERSION = _standard_version(False, DICTIONARY_FINGERPRINT_NONE)


class AnalyzerNotReadyError(Exception):
    """選択した解析方式の準備がまだ完了していない状態を表す例外。"""


class AnalyzerUnavailableError(Exception):
    """解析サービス自体が利用不能な状態を表す例外。"""


class AnalyzerStatus(BaseModel):
    """GET /api/v1/JapaneseAnalyzer/statuses が返す現在の解析状態。"""

    worker_type: str = "JapaneseAnalyzer"
    ready: bool
    analyzer_mode: str
    analyzer_version: str | None


@dataclass(frozen=True, slots=True)
class AnalysisResult:
    """1要求の解析結果とHTTP応答ヘッダー・診断ログへ転記する実行メタ情報。"""

    query: VoiceVoxQuery
    analyzer_mode: str
    analyzer_version: str
    fallback: bool = False
    dictionary_applied_count: int = 0
    normalization_applied_count: int = 0


class QueryAnalyzer(Protocol):
    """HTTP層が依存する日本語解析バックエンドの最小境界。"""

    def status(self) -> AnalyzerStatus:
        """現在の準備状態、解析方式、キャッシュ参照用の版識別子を返す。"""
        ...

    def analyze(self, text: str, style_id: int) -> AnalysisResult:
        """入力テキストと話者IDから合成可能なVoiceVoxQueryを生成する。"""
        ...

    def close(self) -> None:
        """解析バックエンドが所有する接続やモデル資源を解放する。"""
        ...


class VoiceVoxStandardAnalyzer:
    """辞書と規則を適用した読み上げ文でVOICEVOXの/audio_queryを取得する標準解析バックエンド。

    準備状態を明示的に管理し、未準備時はstatusesでHTTP 503、audio_queryで
    AnalyzerNotReadyErrorを返すことで、後続のモデル読込み待ちと同じ死活契約を保つ。
    """

    def __init__(
        self,
        client: VoiceVoxQueryClient,
        *,
        ready: bool = True,
        dictionary: ReadingDictionary | None = None,
        enable_normalization_rules: bool = True,
    ) -> None:
        """VOICEVOXクライアントと初期の準備状態を保持する。"""
        self._client = client
        self._dictionary = (
            dictionary if dictionary is not None else ReadingDictionary.empty()
        )
        self._rules_enabled = enable_normalization_rules
        self._version = _standard_version(
            self._rules_enabled, self._dictionary.fingerprint
        )
        self._lock = Lock()
        self._ready = ready

    def set_ready(self, ready: bool) -> None:
        """準備状態を切り替える。起動直後の初期化中や終了処理から更新する。"""
        with self._lock:
            self._ready = ready

    def status(self) -> AnalyzerStatus:
        """現在の準備状態を返す。未準備時はキャッシュ参照用の版識別子をNoneにする。"""
        with self._lock:
            ready = self._ready
        return AnalyzerStatus(
            worker_type="JapaneseAnalyzer",
            ready=ready,
            analyzer_mode=STANDARD_ANALYZER_MODE,
            analyzer_version=self._version if ready else None,
        )

    def analyze(self, text: str, style_id: int) -> AnalysisResult:
        """準備完了を確認したうえでVOICEVOXの/audio_queryへ委譲する。

        Raises:
            AnalyzerNotReadyError: サービスが準備未完了の場合。
            VoiceVoxClientError: 上流VOICEVOXの解決・通信・応答検証に失敗した場合。
        """
        with self._lock:
            ready = self._ready
        if not ready:
            raise AnalyzerNotReadyError("JapaneseAnalyzer is not ready")
        preparation = prepare_reading_text(
            text,
            dictionary=self._dictionary,
            enable_normalization_rules=self._rules_enabled,
            mode="voicevox",
        )
        query = self._client.audio_query(
            text=preparation.reading_text, style_id=style_id
        )
        return AnalysisResult(
            query=query,
            analyzer_mode=STANDARD_ANALYZER_MODE,
            analyzer_version=self._version,
            fallback=False,
            dictionary_applied_count=preparation.dictionary_applied_count,
            normalization_applied_count=preparation.normalization_applied_count,
        )

    def close(self) -> None:
        """状態を未準備へ戻してから所有するVOICEVOXクライアントを閉じる。"""
        self.set_ready(False)
        self._client.close()
