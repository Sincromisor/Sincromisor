"""接続単位で日本語解析先を解決し、要求ごとのキャッシュ条件に実際の応答を記録する。

VOICEVOX本体の音声合成タイムアウト（5秒/30秒）とは独立した短い待機上限で
日本語解析サービスへ問い合わせる。未登録・503・接続不能・タイムアウトが発生した
要求は即座にVOICEVOX直接接続へ代替し、同一WebSocket接続内でもクールダウン経過後の
発話境界でConsul再探索と `/statuses` 版照合を行って自律復帰する。
"""

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from threading import Event
from time import monotonic
from typing import Literal

import requests
from pydantic import BaseModel, Field
from sincro_config import ServiceDiscoveryReferrer
from sincro_config.runtime_diagnostics import failure_fields
from sincro_models import VoiceSynthesizerRequest, VoiceVoxQuery

from .analysis_cache import AnalysisCache, AnalyzerVersion

_LOG = logging.getLogger("sincro.VoiceSynthesizer")

# 実測では通常時の解析最大遅延が約1.0秒（4並列）・ワーカー再起動が約0.14秒のため、
# 正常な高負荷での誤代替を避けつつ障害時の会話停止を数秒以内へ抑える既定値とする。
DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS = 1.5
DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS = 3.0
# 一過性障害中に毎発話タイムアウトを繰り返さないための再探索待機時間（秒）。
DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS = 15.0


@dataclass(frozen=True)
class AnalyzerClientConfig:
    """日本語解析クライアントのHTTP待機上限と障害後の再探索間隔を保持する。"""

    connect_timeout: float = DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS
    read_timeout: float = DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS
    recovery_cooldown: float = DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS

    def __post_init__(self) -> None:
        """非有限値や0以下の待機上限・クールダウンを拒否する。"""
        for name, value in (
            ("connect_timeout", self.connect_timeout),
            ("read_timeout", self.read_timeout),
            ("recovery_cooldown", self.recovery_cooldown),
        ):
            if not math.isfinite(value) or value <= 0:
                raise ValueError(f"{name} must be a positive finite number.")

    @property
    def timeout(self) -> tuple[float, float]:
        """requestsへ渡す `(connect_timeout, read_timeout)` を返す。"""
        return (self.connect_timeout, self.read_timeout)


class _Status(BaseModel):
    """未準備や識別できない版で保存済み音声を参照しない。"""

    worker_type: Literal["JapaneseAnalyzer"]
    ready: Literal[True]
    analyzer_mode: str = Field(pattern=r"\S")
    analyzer_version: str = Field(pattern=r"\S")


class AnalyzerError(Exception):
    """直接接続で再送しない解析応答。本文やURLを診断に渡さない。"""

    def __init__(self, status: int | None) -> None:
        """上流障害を示す状態を保持し、200は検証失敗、NoneはHTTP応答の破損を表す。"""
        self.status_code = status
        super().__init__("Invalid analyzer response")


def check_cancelled(cancelled: Event) -> None:
    """同期通信を抜けた直後と、次の通信に移る直前に取消を反映する。"""
    if cancelled.is_set():
        raise InterruptedError("Synthesis cancelled")


class AnalyzerClient:
    """同じWebSocket接続で順に処理する要求が使う解析クライアント。

    Sessionの所有権と解放は接続のExitStackが担い、自律復帰時も同じSessionを再利用する。
    障害発生時は古い接続先と版を破棄してクールダウンへ入り、直近で直接代替した発話が
    終わってクールダウンを経過した新しい発話境界でのみ再探索と版照合を試みる。
    """

    def __init__(
        self,
        referrer: ServiceDiscoveryReferrer,
        session: requests.Session,
        config: AnalyzerClientConfig | None = None,
        *,
        clock: Callable[[], float] | None = None,
    ) -> None:
        """初期化では通信せず、WebSocketのイベントループを塞がない。"""
        self.referrer = referrer
        self.session = session
        self.config = config or AnalyzerClientConfig()
        self.timeout: tuple[float, float] = self.config.timeout
        self._clock = clock
        self._url: str | None = None
        self._version: AnalyzerVersion | None = None
        self._disabled = False
        self._retry_after: float | None = None
        self._fallback_speech_id: object | None = None
        self._pending_recovery = False

    def _now(self) -> float:
        """単調時計の現在時刻（秒）を返す。"""
        return self._clock() if self._clock is not None else monotonic()

    def _disable(
        self,
        ids: dict[str, object],
        stage: str,
        error: Exception,
        *,
        recovery_attempt: bool = False,
    ) -> None:
        """障害後の接続先・版を破棄してクールダウンへ移行し、代替発生を記録する。"""
        self._disabled = True
        self._pending_recovery = False
        self._url = None
        self._version = None
        self._retry_after = self._now() + self.config.recovery_cooldown
        self._fallback_speech_id = ids.get("speech_id")
        _LOG.warning(
            {
                "event": "synthesis_query_fallback",
                **ids,
                "action": "fallback",
                "stage": stage,
                "peer": "japanese_analyzer",
                "cooldown_seconds": self.config.recovery_cooldown,
                "recovery_attempt": recovery_attempt,
                **failure_fields(error),
            }
        )

    def _record_recovery(self, ids: dict[str, object], stage: str) -> None:
        """復帰試行後の実解析成功または解析版キャッシュ命中時に一度だけ復帰を記録する。"""
        if not self._pending_recovery or self._version is None:
            return
        self._pending_recovery = False
        _LOG.info(
            {
                "event": "synthesis_query_recovery",
                **ids,
                "outcome": "recovered",
                "stage": stage,
                "peer": "japanese_analyzer",
                "analyzer_mode": self._version.mode,
                "analyzer_version": self._version.version,
            }
        )

    def confirm_cache_hit(self, ids: dict[str, object]) -> None:
        """解析版キャッシュ命中で要求が完了した際に、保留中の自律復帰記録を確定する。"""
        self._record_recovery(ids, "cache")

    def _skip_recovery_reason(self, ids: dict[str, object]) -> tuple[str | None, float]:
        """障害中かつ再探索を見送る条件を判定し、理由と残クールダウン秒数を返す。"""
        remaining = (
            max(0.0, self._retry_after - self._now())
            if self._retry_after is not None
            else 0.0
        )
        speech_id = ids.get("speech_id")
        # 直接代替で開始した発話の途中チャンクで解析へ戻すと声の読み・抑揚が途中で変わるため、
        # クールダウン経過後も次の発話境界までは直接接続を維持する。
        if speech_id is not None and speech_id == self._fallback_speech_id:
            return ("same_speech", remaining)
        if remaining > 0.0:
            # クールダウン中に直接代替した別発話も、完了まで途中切替を抑止するため記録する。
            if speech_id is not None:
                self._fallback_speech_id = speech_id
            return ("cooldown", remaining)
        return (None, 0.0)

    def _resolve(
        self,
        cancelled: Event,
        ids: dict[str, object],
        *,
        recovery_attempt: bool,
    ) -> None:
        """Consulから候補を探索して `/statuses` の準備完了と版を検証する。"""
        try:
            service = self.referrer.get_random_worker(worker_type="JapaneseAnalyzer")
        except Exception as error:  # noqa: BLE001  # reason: 任意サービスの探索失敗は接続を維持して直接合成へ戻す。
            self._disable(ids, "lookup", error, recovery_attempt=recovery_attempt)
            check_cancelled(cancelled)
            return
        check_cancelled(cancelled)
        if service is None:
            self._disable(
                ids,
                "lookup",
                LookupError("No healthy analyzer"),
                recovery_attempt=recovery_attempt,
            )
            return
        candidate_url = f"http://{service.service_address}:{service.service_port}/api/v1/JapaneseAnalyzer"
        try:
            with self.session.get(
                candidate_url + "/statuses",
                timeout=self.timeout,
                allow_redirects=False,
                stream=True,
            ) as response:
                if response.status_code != 200:
                    raise requests.HTTPError(response=response)
                status = _Status.model_validate_json(response.content, strict=True)
                version = AnalyzerVersion(status.analyzer_mode, status.analyzer_version)
        except (requests.RequestException, ValueError) as error:
            self._disable(ids, "statuses", error, recovery_attempt=recovery_attempt)
            check_cancelled(cancelled)
            return
        check_cancelled(cancelled)
        self._url = candidate_url
        self._version = version
        self._disabled = False
        self._retry_after = None
        self._fallback_speech_id = None
        # `/statuses` 通過直後の `audio_query` が失敗するフラッピングで偽の復帰ログを出さないよう、
        # 実解析成功または解析版キャッシュ命中まで復帰確定を遅延する。
        self._pending_recovery = recovery_attempt

    def prepare(self, cancelled: Event, ids: dict[str, object]) -> AnalysisCache:
        """キャッシュ参照前に接続先と版を解決し、障害中は発話境界とクールダウンで復帰を判断する。"""
        check_cancelled(cancelled)
        if self._disabled:
            reason, remaining = self._skip_recovery_reason(ids)
            if reason is not None:
                _LOG.info(
                    {
                        "event": "synthesis_query_fallback",
                        **ids,
                        "action": "skip",
                        "reason": reason,
                        "peer": "japanese_analyzer",
                        "remaining_cooldown_ms": remaining * 1000,
                    }
                )
                return AnalysisCache(None, fallback=True)
            self._resolve(cancelled, ids, recovery_attempt=True)
        elif self._version is None:
            self._resolve(cancelled, ids, recovery_attempt=False)
        return AnalysisCache(self._version, fallback=True if self._disabled else None)

    def query(
        self,
        request: VoiceSynthesizerRequest,
        analysis: AnalysisCache,
        ids: dict[str, object],
    ) -> VoiceVoxQuery | None:
        """接続失敗・時間切れ・503だけを直接接続へ代替する。上流障害や不正入力は再送しない。"""
        if self._disabled or self._url is None:
            return None
        recovering = self._pending_recovery
        try:
            # 本文の読取りより先に状態を判定し、502等のエラー本文が遅くても再送しない。
            with self.session.post(
                self._url + "/voicevox/audio_query",
                json={"text": request.message, "style_id": request.style_id},
                timeout=self.timeout,
                allow_redirects=False,
                stream=True,
            ) as response:
                if response.status_code == 503:
                    self._disable(
                        ids,
                        "audio_query",
                        requests.HTTPError(response=response),
                        recovery_attempt=recovering,
                    )
                    analysis.fallback = True
                    return None
                if response.status_code != 200:
                    raise AnalyzerError(response.status_code)
                try:
                    query = VoiceVoxQuery.model_validate_json(response.content)
                except ValueError as error:
                    raise AnalyzerError(200) from error
                headers = response.headers
                analysis.actual = AnalyzerVersion(
                    headers.get("X-Analyzer-Mode", ""),
                    headers.get("X-Analyzer-Version", ""),
                )
                analysis.fallback = {"true": True, "false": False}.get(
                    headers.get("X-Analyzer-Fallback", "")
                )
                self._record_recovery(ids, "audio_query")
                # 更新が見えたら次の要求で版を再解決し、旧版の命中を避ける。
                if analysis.fallback is not True and analysis.actual != self._version:
                    self._version = None
                return query
        except (requests.ConnectionError, requests.Timeout) as error:
            self._disable(ids, "audio_query", error, recovery_attempt=recovering)
            analysis.fallback = True
            return None
        except requests.RequestException as error:
            raise AnalyzerError(None) from error
