"""VOICEVOXの/audio_queryへ安全に接続し、応答をVoiceVoxQueryへ検証する。"""

import math
from collections.abc import Callable
from dataclasses import dataclass
from queue import Empty, Full, LifoQueue
from threading import Lock
from time import monotonic
from typing import Literal

import requests
from pydantic import ValidationError
from requests.adapters import HTTPAdapter
from sincro_models.VoiceVoxQuery import VoiceVoxMora, VoiceVoxQuery

# 既存のVoiceVox.pyと同じ接続・読取り待機上限（秒）。
DEFAULT_VOICEVOX_CONNECT_TIMEOUT = 5.0
DEFAULT_VOICEVOX_READ_TIMEOUT = 30.0
# アイドル保持するHTTP Sessionの上限。AnyIOのスレッド増減でSessionが蓄積するのを防ぐ。
DEFAULT_MAX_IDLE_SESSIONS = 16
# /audio_query応答の読取り塊と上限サイズ（16 MiB）。異常な応答によるメモリ枯渇を防ぐ。
_RESPONSE_CHUNK_SIZE = 16384
_MAX_RESPONSE_BYTES = 16 * 1024 * 1024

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
    for phrase in query.accent_phrases:
        if phrase.pause_mora is not None and not _is_finite_mora(phrase.pause_mora):
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned non-finite pause_mora field"
            )
        for mora in phrase.moras:
            if not _is_finite_mora(mora):
                raise VoiceVoxInvalidResponseError(
                    "VOICEVOX returned non-finite mora field"
                )


class VoiceVoxQueryClient:
    """VOICEVOXの/audio_queryを要求ごとに解決・呼び出し、接続プールを所有する。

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
        try:
            endpoint = self._endpoint_resolver()
        except Exception as error:  # reason: 接続先解決の任意失敗を本文・URLなしの上流解決不能例外へ閉じる。
            raise VoiceVoxEndpointUnavailableError(
                "Failed to resolve VOICEVOX endpoint"
            ) from error
        if endpoint is None:
            raise VoiceVoxEndpointUnavailableError("VOICEVOX endpoint is unavailable")

        session = self._borrow_session()
        reusable = False
        params: dict[str, str | int] = {"speaker": style_id, "text": text}
        try:
            read_deadline = monotonic() + self._read_timeout
            with session.post(
                url=f"{endpoint.base_url}/audio_query",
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

        try:
            query = VoiceVoxQuery.model_validate_json(payload)
        except ValidationError as error:
            raise VoiceVoxInvalidResponseError(
                "VOICEVOX returned invalid VoiceVoxQuery payload"
            ) from error
        _validate_finite_query(query)
        return query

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
