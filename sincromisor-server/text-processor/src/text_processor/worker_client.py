"""OpenAI互換SSE（hermes-agent等）のHTTPストリームを検証し、本文デルタだけを抽出する。

TextProcessorのworkerバックエンド実装としてChatBackendClient契約を満たし、
ChatTextProcessorWorkerの句分割（SpeechPhrases）・TTFT計測・取消制御へ接続する。
自律ツール実行の副作用を防ぐためsupports_speculative=Falseを宣言する。
"""

import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from dataclasses import dataclass
from time import perf_counter
from typing import Self
from urllib.parse import urlsplit

import aiohttp
from pydantic import BaseModel, ConfigDict, ValidationError
from sincro_config.runtime_diagnostics import failure_fields

from .chat_backend import (
    DEFAULT_WORKER_MODEL,
    DEFAULT_WORKER_STREAM_TOOL_PROGRESS,
    ChatBackendConfigurationError,
    ChatBackendKind,
    ChatStreamError,
    ChatTurnInput,
)

# 接続・無受信待ちの既定上限秒数。ツール待ち中のSSE keepaliveは受信として扱う。
DEFAULT_WORKER_TIMEOUT_SECONDS: float = 30.0
_CHAT_COMPLETIONS_PATH = "/v1/chat/completions"

# 診断ログへ記録するfinish_reasonを有限な既知集合へ制限し、外部自由文の露出を防ぐ。
_KNOWN_FINISH_REASONS = frozenset(
    {"stop", "length", "content_filter", "tool_calls", "function_call", "error"}
)


class _WorkerDelta(BaseModel):
    """OpenAI互換SSEのdeltaから読み上げ本文だけを検証して取り出す。"""

    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    content: str | None = None


class _WorkerChoice(BaseModel):
    """OpenAI互換SSEの1候補から本文デルタと終了理由だけを保持する。"""

    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    delta: _WorkerDelta | None = None
    finish_reason: str | None = None


class _WorkerStreamChunk(BaseModel):
    """OpenAI互換SSEの1イベントJSONを境界で検証し、本文やエラー詳細を例外へ露出しない。"""

    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    choices: list[_WorkerChoice] | None = None
    error: object = None


@dataclass(slots=True)
class _WorkerStreamState:
    """1発話ストリーム中に観測したHTTP状態と終了理由を診断ログへ引き渡す。"""

    http_status: int | None = None
    finish_reason: str | None = None


@dataclass(frozen=True, slots=True)
class WorkerClientConfig:
    """OpenAI互換workerバックエンドへの接続設定を保持する。"""

    base_url: str
    model: str = DEFAULT_WORKER_MODEL
    api_key: str | None = None
    stream_tool_progress: bool = DEFAULT_WORKER_STREAM_TOOL_PROGRESS
    timeout_seconds: float = DEFAULT_WORKER_TIMEOUT_SECONDS


class WorkerResponseError(ChatStreamError):
    """正常応答として確定できないworker配信を、URL・本文・認証値を含まない理由で分類する。"""

    def __init__(
        self,
        message: str,
        *,
        reason: str = "invalid_stream",
        status: int | None = None,
    ) -> None:
        super().__init__(message, reason=reason)
        # runtime_diagnostics.failure_fields が HTTP ステータスを自動抽出できるよう status を持つ。
        self.status = status


def validate_worker_base_url(raw_url: str) -> str:
    """workerベースURLを検証し、末尾スラッシュを除いた正規化済みURLを返す。

    Raises:
        ChatBackendConfigurationError: 空値、http/https以外のスキーム、ホスト欠落、
            不正ポート、制御文字・空白、またはクエリ/フラグメントを含む場合。
            例外メッセージには元のURLを含めない。
    """
    stripped = raw_url.strip()
    if not stripped:
        raise ChatBackendConfigurationError(
            "Worker URL is required for worker chat backend.",
        )
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F or ch.isspace() for ch in stripped):
        raise ChatBackendConfigurationError(
            "Worker URL must be a valid http or https base URL.",
        )
    parsed = urlsplit(stripped)
    try:
        _ = parsed.port
    except ValueError as error:
        raise ChatBackendConfigurationError(
            "Worker URL must be a valid http or https base URL.",
        ) from error
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.query
        or parsed.fragment
    ):
        raise ChatBackendConfigurationError(
            "Worker URL must be a valid http or https base URL.",
        )
    return stripped.rstrip("/")


def _normalize_finish_reason(raw_reason: str | None) -> str | None:
    """外部サーバーのfinish_reasonを診断ログ向けの有限集合へ丸める。"""
    if raw_reason is None:
        return None
    return raw_reason if raw_reason in _KNOWN_FINISH_REASONS else "other"


def _http_failure_reason(status: int) -> str:
    """非2xxのHTTPステータスを共通診断ログの原因コードへ分類する。"""
    return {
        401: "permission_denied",
        403: "permission_denied",
        404: "not_found",
    }.get(status, "http_failure")


class WorkerClient:
    """WebSocket接続単位でHTTPプールを所有し、OpenAI互換SSEストリームを配信する。

    ChatTextProcessorWorkerが__aenter__ / __aexit__で接続プールの生存期間を所有し、
    各発話の生成器はaclosingで確実に解放される。
    """

    backend_kind: ChatBackendKind = "worker"
    # 自律ツール実行の副作用を防ぐため、Go調停器からの暫定投機要求を受理しない。
    supports_speculative: bool = False

    def __init__(self, config: WorkerClientConfig) -> None:
        """接続設定を検証してエンドポイントURLと接続・無受信タイムアウトを初期化する。"""
        self.base_url = validate_worker_base_url(config.base_url)
        normalized_model = config.model.strip()
        if not normalized_model:
            raise ChatBackendConfigurationError(
                "Worker model is required for worker chat backend.",
            )
        self.model = normalized_model
        normalized_key = (config.api_key or "").strip()
        self.api_key: str | None = normalized_key or None
        self.stream_tool_progress = config.stream_tool_progress
        # ベースURL、APIバージョン付きURL、完全エンドポイントを同じ形へ揃える。
        prefix = (
            self.base_url.removesuffix(_CHAT_COMPLETIONS_PATH)
            if self.base_url.endswith(_CHAT_COMPLETIONS_PATH)
            else self.base_url.removesuffix("/v1")
        )
        self.url = f"{prefix}{_CHAT_COMPLETIONS_PATH}"
        self.session: aiohttp.ClientSession | None = None
        # ツール実行中のSSE keepaliveは受信として扱い、完全な無受信時間だけ上限を課す。
        self.timeout = aiohttp.ClientTimeout(
            total=None,
            connect=config.timeout_seconds,
            sock_read=config.timeout_seconds,
        )

    async def __aenter__(self) -> Self:
        """WebSocket処理と同じイベントループ上でHTTP接続プールを生成する。"""
        self.session = aiohttp.ClientSession(timeout=self.timeout)
        return self

    async def __aexit__(
        self,
        exc_type: object,
        exc_val: object,
        exc_tb: object,
        /,
    ) -> None:
        """進行中ストリームの回収後にHTTP接続プールを閉じる。"""
        del exc_type, exc_val, exc_tb
        if self.session is not None:
            await self.session.close()

    async def commit_speculative(self, session_id: str, speculative_id: str) -> bool:
        """workerバックエンドは投機的生成を行わないため常にFalseを返す。"""
        del session_id, speculative_id
        return False

    async def discard_speculative(self, session_id: str, speculative_id: str) -> bool:
        """workerバックエンドは投機的生成を行わないため常にFalseを返す。"""
        del session_id, speculative_id
        return False

    def stream_turn(self, turn: ChatTurnInput) -> AsyncGenerator[str]:
        """ChatBackendClient契約の1ターン入力をOpenAI互換ストリームへ委譲する。"""
        return self.chat(turn.query, turn.session_id)

    async def chat(self, query: str, session_id: str) -> AsyncGenerator[str]:
        """HTTP/SSEの正常終端・取消・失敗を分類し、本文・URL・APIキーなしで診断ログを残す。"""
        started = perf_counter()
        ttft_ms: float | None = None
        state = _WorkerStreamState()
        diagnostic: dict[str, object] = {
            "event": "agent_stream",
            "peer": "worker",
            "backend": self.backend_kind,
            "stage": "stream",
            "session_id": session_id,
            "speculative": False,
            "outcome": "success",
            "finish_reason": None,
        }
        try:
            async with aclosing(self._chat(query, session_id, state)) as stream:
                async for text in stream:
                    if text and ttft_ms is None:
                        ttft_ms = (perf_counter() - started) * 1000
                    yield text
        except asyncio.CancelledError, GeneratorExit:
            diagnostic.update(outcome="cancelled", reason="cancelled")
            raise
        except Exception as error:
            diagnostic.update(failure_fields(error))
            diagnostic["outcome"] = "failed"
            if isinstance(error, WorkerResponseError):
                diagnostic["reason"] = error.reason
                if error.status is not None or error.reason == "connection_failed":
                    diagnostic["stage"] = "http"
            raise
        finally:
            if state.http_status is not None:
                diagnostic["http_status"] = state.http_status
            diagnostic["finish_reason"] = state.finish_reason
            diagnostic["ttft_ms"] = ttft_ms
            diagnostic["duration_ms"] = (perf_counter() - started) * 1000
            logging.getLogger("sincro.WorkerClient").info(diagnostic)

    def _build_headers(self, session_id: str) -> dict[str, str]:
        """SSE要求・セッション識別・任意のBearer認証ヘッダーを組み立てる。"""
        headers = {
            "Accept": "text/event-stream",
            "X-Session-Id": session_id,
        }
        if self.api_key is not None:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def _build_payload(self, query: str, session_id: str) -> dict[str, object]:
        """OpenAI互換/v1/chat/completions向けの音声対話ストリーミング要求JSONを組み立てる。"""
        return {
            "model": self.model,
            "messages": [{"role": "user", "content": query}],
            "stream": True,
            "stream_tool_progress": self.stream_tool_progress,
            "user": f"sincromisor:{session_id}",
        }

    def _parse_sse_chunk(
        self,
        value: str,
        *,
        finished: bool,
        state: _WorkerStreamState,
    ) -> tuple[str | None, bool]:
        """SSEイベントJSONを検証し、非空本文断片とfinish_reason=='stop'到達状態を返す。"""
        try:
            chunk = _WorkerStreamChunk.model_validate_json(value)
        except ValidationError as error:
            raise WorkerResponseError(
                "Worker stream sent an invalid JSON chunk.",
                reason="invalid_data",
            ) from error
        if chunk.error is not None:
            raise WorkerResponseError(
                "Worker stream reported an error.",
                reason="remote_error",
            )
        if chunk.choices is None:
            raise WorkerResponseError(
                "Worker stream chunk is missing choices.",
                reason="invalid_stream",
            )
        # usage等の空choicesチャンクは[DONE]直前にも届き得るため、本文なしで読み飛ばす。
        if not chunk.choices:
            return None, False
        if finished:
            raise WorkerResponseError(
                "Worker sent a choice after finish_reason.",
                reason="invalid_stream",
            )
        choice = chunk.choices[0]
        raw_finish = choice.finish_reason
        if raw_finish is not None:
            normalized_finish = _normalize_finish_reason(raw_finish)
            state.finish_reason = normalized_finish
            if raw_finish != "stop":
                error_reason = {
                    "length": "length",
                    "content_filter": "content_filter",
                    "error": "remote_error",
                }.get(normalized_finish or "", "invalid_finish_reason")
                raise WorkerResponseError(
                    "Worker response did not finish with stop.",
                    reason=error_reason,
                )
        content = choice.delta.content if choice.delta is not None else None
        non_empty_text = content if content else None
        return non_empty_text, raw_finish == "stop"

    async def _chat(
        self,
        query: str,
        session_id: str,
        state: _WorkerStreamState,
    ) -> AsyncGenerator[str]:
        """/v1/chat/completionsへPOSTし、finish_reason=='stop'と[DONE]が揃うまで本文を流す。

        Raises:
            RuntimeError: クライアントが__aenter__で開かれていない場合。
            TimeoutError: 接続または無受信タイムアウトを超過した場合。
            WorkerResponseError: HTTP非2xx、接続失敗、不正JSON、異常finish_reason、途中EOFの場合。
        """
        if self.session is None:
            raise RuntimeError("Worker client is not open.")
        try:
            # リダイレクト先へのBearerトークン誤転送を防ぐため自動追従を無効化する。
            async with self.session.post(
                self.url,
                headers=self._build_headers(session_id),
                json=self._build_payload(query, session_id),
                allow_redirects=False,
            ) as response:
                state.http_status = response.status
                if response.status < 200 or response.status >= 300:
                    raise WorkerResponseError(
                        f"Worker HTTP request failed with status {response.status}.",
                        reason=_http_failure_reason(response.status),
                        status=response.status,
                    )
                async for text in self._iter_sse_text(response, state):
                    yield text
        except TimeoutError:
            raise
        except aiohttp.ClientError as error:
            # aiohttp例外の文字列には接続先URLが含まれ得るため固定文へ包み直す。
            raise WorkerResponseError(
                "Worker HTTP connection failed.",
                reason="connection_failed",
            ) from error

    async def _iter_sse_text(
        self,
        response: aiohttp.ClientResponse,
        state: _WorkerStreamState,
    ) -> AsyncGenerator[str]:
        """SSEフレームを読み進め、stopと[DONE]の両方が揃ったときだけ正常終了する。"""
        finished = False
        data: list[str] = []
        async for raw_line in response.content:
            try:
                line = raw_line.decode("utf-8").rstrip("\r\n")
            except UnicodeDecodeError as error:
                raise WorkerResponseError(
                    "Worker stream sent invalid UTF-8 data.",
                    reason="invalid_data",
                ) from error
            if line.startswith("data:"):
                data.append(line[5:].removeprefix(" "))
            if line or not data:
                continue
            value = "\n".join(data)
            data.clear()
            if value == "[DONE]":
                if not finished:
                    raise WorkerResponseError(
                        "Worker stream ended without stop finish_reason.",
                        reason="invalid_stream",
                    )
                return
            text, reached_stop = self._parse_sse_chunk(
                value, finished=finished, state=state
            )
            if text is not None:
                yield text
            if reached_stop:
                finished = True
        raise WorkerResponseError(
            "Worker stream ended before [DONE].",
            reason="unexpected_eof",
        )
