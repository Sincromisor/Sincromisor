"""接続単位で日本語解析先を解決し、要求ごとのキャッシュ条件に実際の応答を記録する。"""

import logging
from threading import Event
from typing import Literal

import requests
from pydantic import BaseModel, Field
from sincro_config import ServiceDiscoveryReferrer
from sincro_config.runtime_diagnostics import failure_fields
from sincro_models import VoiceSynthesizerRequest, VoiceVoxQuery

from .analysis_cache import AnalysisCache, AnalyzerVersion

_LOG = logging.getLogger("sincro.VoiceSynthesizer")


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
    """同じ接続で順に処理する要求だけが使う。Sessionの解放は接続のExitStackが担う。

    最初の同期読取りで探索し、接続中は版を固定する。サービス障害時は接続の
    残りを直接合成に切り替え、次の接続で改めて探索する。
    """

    def __init__(
        self,
        referrer: ServiceDiscoveryReferrer,
        session: requests.Session,
        timeout: tuple[int, int],
    ) -> None:
        """初期化では通信せず、WebSocketのイベントループを塞がない。"""
        self.referrer = referrer
        self.session = session
        self.timeout = timeout
        self._url: str | None = None
        self._version: AnalyzerVersion | None = None
        self._disabled = False

    def _disable(self, ids: dict[str, object], stage: str, error: Exception) -> None:
        """障害後の要求では解析版キーの参照も止める。"""
        self._disabled = True
        self._version = None
        _LOG.warning(
            {
                "event": "synthesis_query_fallback",
                **ids,
                "stage": stage,
                "peer": "japanese_analyzer",
                **failure_fields(error),
            }
        )

    def prepare(self, cancelled: Event, ids: dict[str, object]) -> AnalysisCache:
        """キャッシュを引く前に接続先と版を決め、生成結果の格納先は毎回新しくする。"""
        check_cancelled(cancelled)
        if self._version is None and not self._disabled:
            try:
                service = self.referrer.get_random_worker(
                    worker_type="JapaneseAnalyzer"
                )
            except Exception as error:  # noqa: BLE001  # reason: 任意サービスの探索失敗は接続を維持して直接合成へ戻す。
                self._disable(ids, "lookup", error)
                return AnalysisCache(None, fallback=True)
            check_cancelled(cancelled)
            if service is None:
                self._disable(ids, "lookup", LookupError("No healthy analyzer"))
            else:
                self._url = f"http://{service.service_address}:{service.service_port}/api/v1/JapaneseAnalyzer"
                try:
                    with self.session.get(
                        self._url + "/statuses",
                        timeout=self.timeout,
                        allow_redirects=False,
                    ) as response:
                        if response.status_code != 200:
                            raise requests.HTTPError(response=response)
                        status = _Status.model_validate_json(
                            response.content, strict=True
                        )
                        self._version = AnalyzerVersion(
                            status.analyzer_mode, status.analyzer_version
                        )
                except (requests.RequestException, ValueError) as error:
                    self._disable(ids, "statuses", error)
                check_cancelled(cancelled)
        return AnalysisCache(self._version, fallback=True if self._disabled else None)

    def query(
        self,
        request: VoiceSynthesizerRequest,
        analysis: AnalysisCache,
        ids: dict[str, object],
    ) -> VoiceVoxQuery | None:
        """接続失敗・時間切れ・503だけを直接接続へ渡す。上流障害や不正入力は再送しない。"""
        if self._disabled or self._url is None:
            return None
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
                        ids, "audio_query", requests.HTTPError(response=response)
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
                # 更新が見えたら次の要求で版を再解決し、旧版の命中を避ける。
                if analysis.fallback is not True and analysis.actual != self._version:
                    self._version = None
                return query
        except (requests.ConnectionError, requests.Timeout) as error:
            self._disable(ids, "audio_query", error)
            analysis.fallback = True
            return None
        except requests.RequestException as error:
            raise AnalyzerError(None) from error
