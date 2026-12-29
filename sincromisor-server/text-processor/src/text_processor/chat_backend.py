"""チャットバックエンドの共通契約・ターン入力・話者ヘッダー正規化を定義する。

TextProcessorのchat経路において、個別バックエンドの通信実装（MastraやOpenAI互換
クライアント）と、句分割・TTFT計測・投機制御を担うChatTextProcessorWorkerの境界となる。
"""

import re
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass
from typing import Literal, Protocol, Self
from urllib.parse import quote

from sincro_models import TextProcessorRequest

# デプロイ時設定で選択できるチャットバックエンド識別子。
ChatBackendKind = Literal["specialist", "family", "worker"]

SUPPORTED_CHAT_BACKENDS: tuple[ChatBackendKind, ...] = (
    "specialist",
    "family",
    "worker",
)
DEFAULT_CHAT_BACKEND: ChatBackendKind = "specialist"
DEFAULT_MASTRA_AGENT_ID: str = "sincromisor-character"
DEFAULT_FAMILY_AGENT_ID: str = "sincromisor-family"
DEFAULT_WORKER_MODEL: str = "hermes-agent"
DEFAULT_WORKER_STREAM_TOOL_PROGRESS: bool = False

# Passkey認証導入前および汎用話者ID時に用いる不変の既定ローカルユーザーID。
DEFAULT_SPEAKER_ID: str = "local-default"
# 認証済み話者ロールの固定語彙と既定値。
SpeakerRole = Literal["admin", "member", "guest"]
DEFAULT_SPEAKER_ROLE: SpeakerRole = "member"
_VALID_SPEAKER_ROLES: frozenset[str] = frozenset({"admin", "member", "guest"})

# 家族記憶ストアと共有する不変user_idの許可文字種と長さ上限。
_SPEAKER_ID_PATTERN = re.compile(r"^[A-Za-z0-9:_-]{1,64}$")
# 認証未導入経路やテスト既定で送られる汎用的な話者IDは既定ユーザーへ寄せる。
_GENERIC_SPEAKER_IDS = frozenset({"user", "anonymous", "guest", "unknown", "default"})
# HTTPヘッダー肥大化を避けるための話者表示名の文字数上限。
_MAX_SPEAKER_NAME_LENGTH = 128


class ChatBackendConfigurationError(RuntimeError):
    """選択されたチャットバックエンドの設定不備または未対応を示す。"""


class ChatStreamError(RuntimeError):
    """正常応答として確定できないストリーム異常を、本文を含まない理由コードで分類する。"""

    def __init__(self, message: str, reason: str = "invalid_stream") -> None:
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class ChatTurnInput:
    """1発話分のバックエンド問い合わせに必要な入力と投機制御フックをまとめる。"""

    query: str
    session_id: str
    speaker_id: str | None = None
    speaker_name: str | None = None
    speaker_role: SpeakerRole = DEFAULT_SPEAKER_ROLE
    speculative_id: str | None = None
    on_response_started: Callable[[], None] | None = None

    @classmethod
    def from_request(
        cls,
        request: TextProcessorRequest,
        *,
        speculative_id: str | None = None,
        on_response_started: Callable[[], None] | None = None,
    ) -> Self:
        """TextProcessorRequestから1ターン分のチャット入力を組み立てる。"""
        return cls(
            query=request.request_message.message,
            session_id=request.session_id,
            speaker_id=request.request_message.speaker_id,
            speaker_name=request.request_message.speaker_name,
            speaker_role=request.speaker_role,
            speculative_id=speculative_id,
            on_response_started=on_response_started,
        )


class ChatBackendClient(Protocol):
    """チャットバックエンドが提供する接続管理・ストリーミング・投機制御の契約。

    ChatTextProcessorWorkerがWebSocket接続単位でクライアントの生存期間を所有し、
    接続開始時に__aenter__、終了回収後に__aexit__を必ず呼び出す。
    """

    backend_kind: ChatBackendKind
    supports_speculative: bool

    async def __aenter__(self) -> Self:
        """WebSocket処理と同じイベントループ上でクライアント資源を初期化する。"""
        ...

    async def __aexit__(
        self,
        exc_type: object,
        exc_val: object,
        exc_tb: object,
        /,
    ) -> None:
        """進行中ストリームの回収後にクライアント資源を解放する。"""
        ...

    def stream_turn(self, turn: ChatTurnInput) -> AsyncGenerator[str]:
        """1発話に対する応答本文のテキスト断片を逐次生成する。

        呼出元はaclosingで生成器を所有し、取消・切断時に確実に閉じる。
        """
        ...

    async def commit_speculative(self, session_id: str, speculative_id: str) -> bool:
        """採用された投機試行の会話履歴を確定保存する。非対応時はFalseを返す。"""
        ...

    async def discard_speculative(self, session_id: str, speculative_id: str) -> bool:
        """未採用の投機試行を明示破棄する。非対応時はFalseを返す。"""
        ...


def normalize_speaker_id(speaker_id: str | None) -> str:
    """話者IDをAgentServerのX-Sincro-Speaker-Id規約へ正規化する。

    未指定・空値・汎用値（user等）・許可文字種外の値は既定ユーザーID（local-default）へ
    フォールバックし、HTTPヘッダーへの不正文字混入と記憶キー汚染を防ぐ。
    """
    if speaker_id is None:
        return DEFAULT_SPEAKER_ID
    stripped = speaker_id.strip()
    if not stripped or stripped.lower() in _GENERIC_SPEAKER_IDS:
        return DEFAULT_SPEAKER_ID
    if _SPEAKER_ID_PATTERN.fullmatch(stripped) is None:
        return DEFAULT_SPEAKER_ID
    return stripped


def normalize_speaker_role(speaker_role: str | None) -> SpeakerRole:
    """話者ロールをAgentServerのX-Sincro-Speaker-Role固定語彙へ正規化する。

    未指定時は既定ロール（member）を返し、未知の非空値は安全側（guest）へ倒す。
    """
    if speaker_role is None:
        return DEFAULT_SPEAKER_ROLE
    normalized = speaker_role.strip().lower()
    if normalized == "admin":
        return "admin"
    if normalized == "member":
        return "member"
    if normalized == "guest":
        return "guest"
    return "guest"


def encode_speaker_name_header(speaker_name: str | None) -> str | None:
    """話者表示名をHTTPヘッダー安全なパーセントエンコード表現へ変換する。

    未指定・空値・制御文字のみの値はNoneを返し、呼び出し側でヘッダーを省略できるようにする。
    """
    if speaker_name is None:
        return None
    # CR/LFやNUL等のASCII制御文字を除去してから長さ上限を適用する。
    cleaned = "".join(
        ch for ch in speaker_name if ord(ch) >= 0x20 and ord(ch) != 0x7F
    ).strip()
    if not cleaned:
        return None
    return quote(cleaned[:_MAX_SPEAKER_NAME_LENGTH], safe="")
