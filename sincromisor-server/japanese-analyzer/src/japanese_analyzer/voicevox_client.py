"""VOICEVOXのクエリ関連API（/audio_query, /accent_phrases, /engine_manifest）へ安全に接続し応答を検証する。"""

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from queue import Empty, Full, LifoQueue
from threading import Lock
from time import monotonic
from typing import Literal

import requests
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    TypeAdapter,
    ValidationError,
)
from requests.adapters import HTTPAdapter
from sincro_models.VoiceVoxQuery import (
    VoiceVoxAccentPhrase,
    VoiceVoxMora,
    VoiceVoxQuery,
)

# 既存のVoiceVox.pyと同じ接続・読取り待機上限（秒）。
DEFAULT_VOICEVOX_CONNECT_TIMEOUT = 5.0
DEFAULT_VOICEVOX_READ_TIMEOUT = 30.0
# /engine_manifest 未実装の互換エンジン向け既定サンプリング周波数（Hz）。
DEFAULT_VOICEVOX_SAMPLING_RATE = 24_000
# アイドル保持するHTTP Sessionの上限。AnyIOのスレッド増減でSessionが蓄積するのを防ぐ。
DEFAULT_MAX_IDLE_SESSIONS = 16
# 接続先ごとのdefault_sampling_rateキャッシュ上限。動的エンドポイント増加時の肥大を防ぐ。
_MAX_CACHED_SAMPLING_RATES = 64
# /audio_query応答の読取り塊と上限サイズ（16 MiB）。異常な応答によるメモリ枯渇を防ぐ。
_RESPONSE_CHUNK_SIZE = 16384
_MAX_RESPONSE_BYTES = 16 * 1024 * 1024

_ACCENT_PHRASE_LIST_ADAPTER = TypeAdapter(list[VoiceVoxAccentPhrase])


class _EngineManifestPayload(BaseModel):
    """VOICEVOX /engine_manifest のうち既定サンプリング周波数だけを厳密検証するモデル。"""

    model_config = ConfigDict(extra="ignore")

    default_sampling_rate: StrictInt = Field(gt=0)


type TimeoutPhase = Literal["connect", "read", "unknown"]


@dataclass(frozen=True, slots=True)
class VoiceVoxEndpoint:
    """接続先のVOICEVOXホストとポートを表す不変の値オブジェクト。"""

    host: str
    port: int

    @property
    def base_url(self) -> str:
        """HTTP要求で使う基底URLを返す。運用ログや失敗応答には出さない。"""
        return f"http://{self.host}:{self.port}"


type VoiceVoxEndpointResolver = Callable[[], VoiceVoxEndpoint | None]


class VoiceVoxClientError(Exception):
    """VOICEVOX呼び出し失敗の基底例外。本文・カナ・要求URLを含めない。"""


class VoiceVoxEndpointUnavailableError(VoiceVoxClientError):
    """接続先VOICEVOXを解決できない、または利用可能な候補がない失敗。"""


class VoiceVoxTimeoutError(VoiceVoxClientError):
    """VOICEVOXへの接続または応答読取りが待機上限を超えた失敗。"""

    def __init__(self, timeout_phase: TimeoutPhase) -> None:
        self.timeout_phase: TimeoutPhase = timeout_phase
        super().__init__(f"VOICEVOX request timed out ({timeout_phase})")


class VoiceVoxConnectionError(VoiceVoxClientError):
    """VOICEVOXへのHTTP送受信がネットワーク・接続障害で完了しない失敗。"""


class VoiceVoxProtocolError(VoiceVoxClientError):
    """VOICEVOXがHTTP 200以外を返した失敗。状態コードだけを保持する。"""

    def __init__(self, status_code: int) -> None:
        self.status_code = status_code
        # sincro_config.runtime_diagnostics.failure_fieldsが参照する標準属性も揃える。
        self.status = status_code
        super().__init__(f"VOICEVOX HTTP status {status_code}")


class VoiceVoxInvalidResponseError(VoiceVoxClientError):
    """VOICEVOXがHTTP 200でVoiceVoxQueryとして解釈できない応答を返した失敗。"""


def _default_session_factory() -> requests.Session:
    """自動再試行を無効化したHTTP Sessionを生成する。"""
    session = requests.Session()
    adapter = HTTPAdapter(max_retries=0)
    session.mount("http://", adapter)
    session.mount("https://", adapter)
    return session


def _extract_timeout_phase(error: BaseException) -> TimeoutPhase | None:
    """requests/urllib3の例外連鎖を辿り、本文読取り途中のタイムアウトも識別する。

    urllib3 v2のNewConnectionErrorはConnectTimeoutErrorを継承するため、MROではなく
    具象クラス名で判定し、接続拒否をタイムアウトへ誤分類しない。
    """
    seen: set[int] = set()
    stack: list[BaseException] = [error]
    while stack:
        current = stack.pop()
        obj_id = id(current)
        if obj_id in seen:
            continue
        seen.add(obj_id)
        class_name = type(current).__name__
        if class_name in {"ConnectTimeout", "ConnectTimeoutError"}:
            return "connect"
        if class_name in {"ReadTimeout", "ReadTimeoutError"}:
            return "read"
        if isinstance(current, TimeoutError) or class_name == "Timeout":
            return "unknown"
        if current.__cause__ is not None:
            stack.append(current.__cause__)
        if current.__context__ is not None:
            stack.append(current.__context__)
        for arg in current.args:
            if isinstance(arg, BaseException):
                stack.append(arg)
    return None


def _is_finite_mora(mora: VoiceVoxMora) -> bool:
    """モーラ内の全数値がJSONへ安全に直列化できる有限値か判定する。"""
    if mora.consonant_length is not None and not math.isfinite(mora.consonant_length):
        return False
    return math.isfinite(mora.vowel_length) and math.isfinite(mora.pitch)


def _validate_finite_accent_phrases(
    phrases: list[VoiceVoxAccentPhrase],
) -> None:
    """アクセント句列のすべての音素長・音高が有限値であることを検証する。"""
    for phrase in phrases:
        if phrase.pause_mora is not None and not _is_finite_mora(phrase.pause_mora):
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned non-finite pause_mora field"
            )
        for mora in phrase.moras:
            if not _is_finite_mora(mora):
                raise VoiceVoxInvalidResponseError(
                    "VOICEVOX returned non-finite mora field"
                )


def _validate_finite_query(query: VoiceVoxQuery) -> None:
    """非有限値（NaN/Infinity）を含むクエリを拒否し、null化による破損を防ぐ。"""
    scalars = (
        query.speedScale,
        query.pitchScale,
        query.intonationScale,
        query.volumeScale,
        query.prePhonemeLength,
        query.postPhonemeLength,
        query.pauseLengthScale,
    )
    if any(not math.isfinite(value) for value in scalars):
        raise VoiceVoxInvalidResponseError("VOICEVOX returned non-finite scalar field")
    if query.pauseLength is not None and not math.isfinite(query.pauseLength):
        raise VoiceVoxInvalidResponseError("VOICEVOX returned non-finite pauseLength")
    _validate_finite_accent_phrases(query.accent_phrases)


class VoiceVoxQueryClient:
    """VOICEVOXのクエリ関連APIを要求ごとに解決・呼び出し、接続プールを所有する。

    単体起動では固定の接続先リゾルバーを受け取り、後続のConsul連携では要求ごとの
    動的解決へ差し替えられる境界とする。
    Sessionは上限付きの貸出プールで管理し、1要求が1Sessionを排他利用する。
    close()は待機中のSessionを即時に閉じ、進行中の要求が借りているSessionは
    その要求のfinally節で返却代わりに閉じるため、スレッド増減でSessionが蓄積しない。
    """

    def __init__(
        self,
        endpoint_resolver: VoiceVoxEndpointResolver,
        *,
        connect_timeout: float = DEFAULT_VOICEVOX_CONNECT_TIMEOUT,
        read_timeout: float = DEFAULT_VOICEVOX_READ_TIMEOUT,
        max_idle_sessions: int = DEFAULT_MAX_IDLE_SESSIONS,
        session_factory: Callable[[], requests.Session] | None = None,
    ) -> None:
        """接続先解決処理、有限の待機上限、アイドルSession上限を検証して保持する。"""
        if (
            not math.isfinite(connect_timeout)
            or connect_timeout <= 0
            or not math.isfinite(read_timeout)
            or read_timeout <= 0
        ):
            raise ValueError("Timeouts must be positive finite numbers.")
        if max_idle_sessions < 0:
            raise ValueError("max_idle_sessions must be non-negative.")
        self._endpoint_resolver = endpoint_resolver
        self._connect_timeout = connect_timeout
        self._read_timeout = read_timeout
        self._session_factory = session_factory or _default_session_factory
        self._pool: LifoQueue[requests.Session] = LifoQueue(maxsize=max_idle_sessions)
        self._state_lock = Lock()
        self._closed = False
        self._sampling_rate_cache: dict[tuple[str, int], int] = {}
        self._logger = logging.getLogger("sincro.VoiceVoxQueryClient")

    def _borrow_session(self) -> requests.Session:
        """待機プールからSessionを借り、空きがなければ新規生成する。"""
        with self._state_lock:
            if self._closed:
                raise VoiceVoxConnectionError("VOICEVOX client is closed")
            try:
                return self._pool.get_nowait()
            except Empty:
                pass
        session = self._session_factory()
        with self._state_lock:
            if self._closed:
                session.close()
                raise VoiceVoxConnectionError("VOICEVOX client is closed")
        return session

    def _release_session(self, session: requests.Session, *, reusable: bool) -> None:
        """正常終了したSessionを上限内でプールへ戻し、終了済み・異常・超過分は閉じる。"""
        if not reusable:
            session.close()
            return
        with self._state_lock:
            if self._closed:
                session.close()
                return
            try:
                self._pool.put_nowait(session)
            except Full:
                session.close()

    def _read_response_body(
        self, response: requests.Response, deadline: float
    ) -> bytes:
        """要求全体の期限とサイズ上限を守って応答本文を読み切る。"""
        chunks = bytearray()
        raw = response.raw
        if getattr(raw, "chunked", False) or not hasattr(raw, "read1"):
            for chunk in response.iter_content(chunk_size=_RESPONSE_CHUNK_SIZE):
                if monotonic() > deadline:
                    raise VoiceVoxTimeoutError("read")
                if not chunk:
                    continue
                chunks.extend(chunk)
                if len(chunks) > _MAX_RESPONSE_BYTES:
                    raise VoiceVoxInvalidResponseError(
                        "VOICEVOX response exceeded size limit"
                    )
        else:
            # Content-Length付き応答ではread1()で到着済みパケットごとに期限を確認する。
            while True:
                if monotonic() > deadline:
                    raise VoiceVoxTimeoutError("read")
                chunk = raw.read1(_RESPONSE_CHUNK_SIZE, decode_content=True)
                if not chunk:
                    break
                chunks.extend(chunk)
                if len(chunks) > _MAX_RESPONSE_BYTES:
                    raise VoiceVoxInvalidResponseError(
                        "VOICEVOX response exceeded size limit"
                    )
        if monotonic() > deadline:
            raise VoiceVoxTimeoutError("read")
        return bytes(chunks)

    def _resolve_endpoint(self) -> VoiceVoxEndpoint:
        """接続先リゾルバーからVOICEVOXエンドポイントを解決する。"""
        try:
            endpoint = self._endpoint_resolver()
        except Exception as error:  # reason: 接続先解決の任意失敗を本文・URLなしの上流解決不能例外へ閉じる。
            raise VoiceVoxEndpointUnavailableError(
                "Failed to resolve VOICEVOX endpoint"
            ) from error
        if endpoint is None:
            raise VoiceVoxEndpointUnavailableError("VOICEVOX endpoint is unavailable")
        return endpoint

    def _request_bytes(
        self,
        *,
        method: Literal["GET", "POST"],
        endpoint: VoiceVoxEndpoint,
        path: str,
        params: dict[str, str | int] | None = None,
    ) -> bytes:
        """上限付きプールと全体期限を用いて単一HTTP要求を送り、200本文バイト列を返す。"""
        session = self._borrow_session()
        reusable = False
        try:
            read_deadline = monotonic() + self._read_timeout
            with session.request(
                method=method,
                url=f"{endpoint.base_url}{path}",
                params=params,
                timeout=(self._connect_timeout, self._read_timeout),
                allow_redirects=False,
                stream=True,
            ) as response:
                if response.status_code != 200:
                    raise VoiceVoxProtocolError(response.status_code)
                payload = self._read_response_body(response, read_deadline)
            reusable = True
        except VoiceVoxClientError:
            raise
        except Exception as error:  # reason: requests/urllib3/OSErrorの通信・タイムアウト例外を本文・URLなしで分類する。
            # ヘッダー受信後の本文読取りタイムアウトはConnectionError等で包まれることがあるため
            # 原因連鎖を調べてタイムアウトと接続失敗を正しく区別する。
            timeout_phase = _extract_timeout_phase(error)
            if timeout_phase is not None:
                raise VoiceVoxTimeoutError(timeout_phase) from error
            raise VoiceVoxConnectionError("VOICEVOX request failed") from error
        finally:
            self._release_session(session, reusable=reusable)
        return payload

    def _get_sampling_rate_for_endpoint(self, endpoint: VoiceVoxEndpoint) -> int:
        """接続先エンジンの既定サンプリング周波数をキャッシュ付きで取得する。

        `/engine_manifest` が未実装（404/405）の互換エンジンに限り既定24kHzへ倒し、
        接続失敗・タイムアウト・5xx・不正JSONは上流障害としてそのまま伝える。
        """
        cache_key = (endpoint.host, endpoint.port)
        with self._state_lock:
            cached = self._sampling_rate_cache.get(cache_key)
        if cached is not None:
            return cached

        try:
            payload = self._request_bytes(
                method="GET",
                endpoint=endpoint,
                path="/engine_manifest",
            )
        except VoiceVoxProtocolError as error:
            if error.status_code in (404, 405):
                self._logger.warning(
                    {
                        "event": "voicevox_manifest_unavailable",
                        "upstream_status": error.status_code,
                        "fallback_sampling_rate": DEFAULT_VOICEVOX_SAMPLING_RATE,
                    }
                )
                with self._state_lock:
                    if len(self._sampling_rate_cache) >= _MAX_CACHED_SAMPLING_RATES:
                        self._sampling_rate_cache.clear()
                    self._sampling_rate_cache[cache_key] = (
                        DEFAULT_VOICEVOX_SAMPLING_RATE
                    )
                return DEFAULT_VOICEVOX_SAMPLING_RATE
            raise

        try:
            manifest = _EngineManifestPayload.model_validate_json(payload)
        except ValidationError as error:
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned invalid engine_manifest payload"
            ) from error

        with self._state_lock:
            if len(self._sampling_rate_cache) >= _MAX_CACHED_SAMPLING_RATES:
                self._sampling_rate_cache.clear()
            self._sampling_rate_cache[cache_key] = manifest.default_sampling_rate
        return manifest.default_sampling_rate

    def _fetch_accent_phrases(
        self,
        *,
        endpoint: VoiceVoxEndpoint,
        text: str,
        style_id: int,
        is_kana: bool,
    ) -> list[VoiceVoxAccentPhrase]:
        """指定エンドポイントの/accent_phrasesを呼び出し、有限数値まで検証して返す。"""
        params: dict[str, str | int] = {
            "speaker": style_id,
            "text": text,
            "is_kana": "true" if is_kana else "false",
        }
        payload = self._request_bytes(
            method="POST",
            endpoint=endpoint,
            path="/accent_phrases",
            params=params,
        )
        try:
            phrases = _ACCENT_PHRASE_LIST_ADAPTER.validate_json(payload)
        except ValidationError as error:
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned invalid accent_phrases payload"
            ) from error
        if is_kana and not phrases:
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned empty accent_phrases for kana input"
            )
        _validate_finite_accent_phrases(phrases)
        return phrases

    def audio_query(self, text: str, style_id: int) -> VoiceVoxQuery:
        """入力テキストと話者IDをVOICEVOXの/audio_queryへ送り、検証済みクエリを返す。

        VoiceVox.pyと同じく話者指定はクエリーパラメーター`speaker`へ変換する。
        接続と応答本文読取りの全体期限に上限を設け、自動再試行とリダイレクト追跡は行わない。
        失敗は本文・URLを含まない専用例外で伝える。

        Raises:
            VoiceVoxEndpointUnavailableError: 接続先を解決できなかった場合。
            VoiceVoxTimeoutError: 接続または応答読取りが待機上限を超えた場合。
            VoiceVoxConnectionError: 接続断やクライアント終了済みなどで通信できない場合。
            VoiceVoxProtocolError: VOICEVOXがHTTP 200以外を返した場合。
            VoiceVoxInvalidResponseError: 応答JSONがVoiceVoxQuery契約を満たさない場合。
        """
        endpoint = self._resolve_endpoint()
        payload = self._request_bytes(
            method="POST",
            endpoint=endpoint,
            path="/audio_query",
            params={"speaker": style_id, "text": text},
        )
        try:
            query = VoiceVoxQuery.model_validate_json(payload)
        except ValidationError as error:
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned invalid VoiceVoxQuery payload"
            ) from error
        _validate_finite_query(query)
        return query

    def accent_phrases(
        self,
        text: str,
        style_id: int,
        *,
        is_kana: bool = True,
    ) -> list[VoiceVoxAccentPhrase]:
        """AquesTalk風記法または通常文から指定話者の音素長・音高付きアクセント句列を取得する。"""
        endpoint = self._resolve_endpoint()
        return self._fetch_accent_phrases(
            endpoint=endpoint,
            text=text,
            style_id=style_id,
            is_kana=is_kana,
        )

    def default_sampling_rate(self) -> int:
        """接続先VOICEVOXエンジンの既定サンプリング周波数（Hz）を返す。"""
        endpoint = self._resolve_endpoint()
        return self._get_sampling_rate_for_endpoint(endpoint)

    def accent_phrases_and_sampling_rate(
        self,
        text: str,
        style_id: int,
        *,
        is_kana: bool = True,
    ) -> tuple[list[VoiceVoxAccentPhrase], int]:
        """同一エンドポイントからアクセント句列と既定サンプリング周波数を取得する。

        先に `/accent_phrases` を呼ぶことで、4xx記法不正や上流障害時に不要な
        `/engine_manifest` 要求を発生させない。
        """
        endpoint = self._resolve_endpoint()
        phrases = self._fetch_accent_phrases(
            endpoint=endpoint,
            text=text,
            style_id=style_id,
            is_kana=is_kana,
        )
        sampling_rate = self._get_sampling_rate_for_endpoint(endpoint)
        return phrases, sampling_rate

    def close(self) -> None:
        """待機プール内のSessionをすべて閉じ、以降の借出しを拒否する。"""
        with self._state_lock:
            self._closed = True
            idle_sessions: list[requests.Session] = []
            while True:
                try:
                    idle_sessions.append(self._pool.get_nowait())
                except Empty:
                    break
        for session in idle_sessions:
            session.close()
