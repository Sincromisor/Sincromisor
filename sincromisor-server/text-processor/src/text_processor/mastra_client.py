"""MastraのHTTPストリームを検証し、正常完了までユーザー向け本文だけを取り出す。"""

import asyncio
import logging
from collections.abc import AsyncGenerator, Callable
from contextlib import aclosing
from time import perf_counter
from typing import Literal, Self
from urllib.parse import quote

import aiohttp
from pydantic import BaseModel, ConfigDict, Field
from sincro_config.runtime_diagnostics import failure_fields

from .chat_backend import (
    DEFAULT_CHAT_BACKEND,
    ChatBackendKind,
    ChatStreamError,
    ChatTurnInput,
    SpeakerRole,
    encode_speaker_name_header,
    normalize_speaker_id,
    normalize_speaker_role,
)


class _StepResult(BaseModel):
    """途中ステップとは区別して、会話全体の成功理由を検証する。"""

    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    reason: str
    is_continued: bool = Field(alias="isContinued")


class _Payload(BaseModel):
    """本文と最終理由だけを受け、ツール入力・結果・推論は保持しない。"""

    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    text: str | None = None
    step_result: _StepResult | None = Field(default=None, alias="stepResult")


class _Event(BaseModel):
    """Mastraの実HTTP形式を境界で検証し、不正入力を例外表示へ含めない。"""

    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    type: str = Field(min_length=1)
    payload: _Payload | None = None


class MastraResponseError(ChatStreamError):
    """正常な回答として確定できないMastra配信を、本文を含まない理由で区別する。"""


class MastraClient:
    """会話接続内のHTTPプールを所有し、発話単位で応答だけを解放する。

    specialistとfamilyの両バックエンドが共通に利用し、family選択時のみ
    X-Sincro-Speaker-Id / X-Sincro-Speaker-Name / X-Sincro-Speaker-RoleヘッダーをAgentServerへ伝播する。
    """

    supports_speculative: bool = True

    def __init__(
        self,
        base_url: str,
        api_key: str,
        agent_id: str,
        timeout_seconds: float = 30.0,
        *,
        backend_kind: ChatBackendKind = DEFAULT_CHAT_BACKEND,
    ) -> None:
        """管理下のAPIと認証情報、接続・無受信待ちの上限秒数を保持する。"""
        self.base_url = base_url.rstrip("/")
        self.agent_id = agent_id
        self.backend_kind: ChatBackendKind = backend_kind
        self.url = f"{self.base_url}/api/agents/{quote(agent_id, safe='')}/stream"
        self.api_key = api_key
        self.session: aiohttp.ClientSession | None = None
        # ツール待ちも無受信時間へ含める。本文が届き続ける生成全体は制限しない。
        self.timeout = aiohttp.ClientTimeout(
            total=None,
            connect=timeout_seconds,
            sock_read=timeout_seconds,
        )
        self.control_timeout = aiohttp.ClientTimeout(total=5.0)

    async def __aenter__(self) -> Self:
        """WebSocket処理と同じイベントループ上で接続プールを生成する。"""
        self.session = aiohttp.ClientSession(timeout=self.timeout)
        return self

    async def __aexit__(self, *_exc: object) -> None:
        """呼出元が生成処理を回収した後、接続プールを閉じる。"""
        if self.session is not None:
            await self.session.close()

    async def commit_speculative(self, session_id: str, speculative_id: str) -> bool:
        """採用された投機試行の会話履歴をAgentServerへコミットまたは予約する。"""
        return await self._post_speculative_control(
            "commit", session_id, speculative_id
        )

    async def discard_speculative(self, session_id: str, speculative_id: str) -> bool:
        """破棄された投機試行のステージング履歴をAgentServerから明示破棄する。"""
        return await self._post_speculative_control(
            "discard", session_id, speculative_id
        )

    async def _post_speculative_control(
        self,
        action: Literal["commit", "discard"],
        session_id: str,
        speculative_id: str,
    ) -> bool:
        if self.session is None:
            return False
        started = perf_counter()
        url = f"{self.base_url}/api/sincro/speculative/{action}"
        diagnostic: dict[str, object] = {
            "event": "agent_speculative_control",
            "peer": "agent_server",
            "backend": self.backend_kind,
            "action": action,
            "session_id": session_id,
            "outcome": "success",
        }
        try:
            async with self.session.post(
                url,
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={"session_id": session_id, "speculative_id": speculative_id},
                timeout=self.control_timeout,
            ) as response:
                response.raise_for_status()
                body = await response.json()
                key = "committed" if action == "commit" else "discarded"
                result = bool(isinstance(body, dict) and body.get(key))
                diagnostic[key] = result
                return result
        except Exception as error:  # noqa: BLE001  # reason: 投機制御HTTPの失敗は診断ログへ閉じ、通常会話の継続を妨げない。
            diagnostic.update(failure_fields(error))
            diagnostic["outcome"] = "failed"
            return False
        finally:
            diagnostic["duration_ms"] = (perf_counter() - started) * 1000
            logging.getLogger("sincro.MastraClient").info(diagnostic)

    def stream_turn(self, turn: ChatTurnInput) -> AsyncGenerator[str]:
        """ChatBackendClient契約の1ターン入力をMastraストリームへ委譲する。"""
        if (
            turn.speculative_id is None
            and turn.on_response_started is None
            and self.backend_kind != "family"
        ):
            return self.chat(turn.query, turn.session_id)
        return self.chat(
            turn.query,
            turn.session_id,
            speculative_id=turn.speculative_id,
            on_response_started=turn.on_response_started,
            speaker_id=turn.speaker_id,
            speaker_name=turn.speaker_name,
            speaker_role=turn.speaker_role,
        )

    async def chat(
        self,
        query: str,
        session_id: str,
        *,
        speculative_id: str | None = None,
        on_response_started: Callable[[], None] | None = None,
        speaker_id: str | None = None,
        speaker_name: str | None = None,
        speaker_role: SpeakerRole | None = None,
    ) -> AsyncGenerator[str]:
        """HTTP/SSEの正常終端・取消・失敗を区別し、URL・要求・応答は記録しない。"""
        started = perf_counter()
        # 初回の非空本文までの時間（ms）。未到達は None。
        ttft_ms: float | None = None
        diagnostic: dict[str, object] = {
            "event": "agent_stream",
            "peer": "agent_server",
            "backend": self.backend_kind,
            "stage": "stream",
            "session_id": session_id,
            "speculative": speculative_id is not None,
            "outcome": "success",
        }
        try:
            stream_coro = (
                self._chat(query, session_id)
                if (
                    speculative_id is None
                    and on_response_started is None
                    and self.backend_kind != "family"
                )
                else self._chat(
                    query,
                    session_id,
                    speculative_id=speculative_id,
                    on_response_started=on_response_started,
                    speaker_id=speaker_id,
                    speaker_name=speaker_name,
                    speaker_role=speaker_role,
                )
            )
            async with aclosing(stream_coro) as stream:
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
            if isinstance(error, aiohttp.ClientResponseError):
                diagnostic["stage"] = "http"
            elif isinstance(error, MastraResponseError):
                diagnostic["reason"] = error.reason
            raise
        finally:
            diagnostic["ttft_ms"] = ttft_ms
            diagnostic["duration_ms"] = (perf_counter() - started) * 1000
            logging.getLogger("sincro.MastraClient").info(diagnostic)

    def _build_headers(
        self,
        *,
        speculative_id: str | None,
        speaker_id: str | None,
        speaker_name: str | None,
        speaker_role: SpeakerRole | None = None,
    ) -> dict[str, str]:
        """認証・投機ID・family向け話者メタデータヘッダーを組み立てる。"""
        headers = {"Authorization": f"Bearer {self.api_key}"}
        if speculative_id is not None:
            headers["X-Sincro-Speculative-Id"] = speculative_id
        # specialistの既存HTTP契約を変えないため、話者ヘッダーはfamilyバックエンド選択時だけ付与する。
        if self.backend_kind == "family":
            headers["X-Sincro-Speaker-Id"] = normalize_speaker_id(speaker_id)
            encoded_name = encode_speaker_name_header(speaker_name)
            if encoded_name is not None:
                headers["X-Sincro-Speaker-Name"] = encoded_name
            headers["X-Sincro-Speaker-Role"] = normalize_speaker_role(speaker_role)
        return headers

    def _parse_sse_event(
        self, value: str, *, finished: bool
    ) -> tuple[str | None, bool]:
        """SSEの1イベントJSONを検証し、読み上げ本文断片と正常finish到達状態を返す。"""
        if finished:
            raise MastraResponseError("Mastra sent an event after finish.")
        event = _Event.model_validate_json(value)
        if event.type in {"error", "abort"}:
            raise MastraResponseError(
                "Mastra interrupted the response.",
                reason="remote_abort" if event.type == "abort" else "remote_error",
            )
        if event.type == "text-delta":
            if event.payload is None or event.payload.text is None:
                raise MastraResponseError("Mastra text-delta is missing text.")
            return event.payload.text, False
        if event.type == "finish":
            result = event.payload.step_result if event.payload else None
            if result is None or result.reason != "stop" or result.is_continued:
                raise MastraResponseError(
                    "Mastra response did not finish successfully."
                )
            return None, True
        # step-finishやツール・推論通知は最終結果でも読み上げ本文でもない。
        return None, False

    async def _chat(
        self,
        query: str,
        session_id: str,
        *,
        speculative_id: str | None = None,
        on_response_started: Callable[[], None] | None = None,
        speaker_id: str | None = None,
        speaker_name: str | None = None,
        speaker_role: SpeakerRole | None = None,
    ) -> AsyncGenerator[str]:
        """新しい発話だけを対応threadへ送り、成功finishと[DONE]を受けて終了する。

        呼出元は生成器をaclosingで所有する。HTTP失敗・不正イベント・異常終端・
        途中EOFを例外として伝え、取消時も再試行せず接続を解放する。
        """
        if self.session is None:
            raise RuntimeError("Mastra client is not open.")
        headers = self._build_headers(
            speculative_id=speculative_id,
            speaker_id=speaker_id,
            speaker_name=speaker_name,
            speaker_role=speaker_role,
        )
        async with (
            self.session.post(
                self.url,
                headers=headers,
                json={
                    "messages": [{"role": "user", "content": query}],
                    "memory": {
                        "resource": "sincromisor-local",
                        "thread": f"sincromisor:{session_id}",
                    },
                },
            ) as response,
        ):
            response.raise_for_status()
            # HTTP 200到達時点でAgentServer側がinFlight登録済みのため、保留中のcommit送信を解放する。
            if on_response_started is not None:
                on_response_started()
            finished = False
            data: list[str] = []
            async for raw_line in response.content:
                line = raw_line.decode("utf-8").rstrip("\r\n")
                # SSEの空行でイベントを確定する。コメントやevent/id行は本文にしない。
                if line.startswith("data:"):
                    data.append(line[5:].removeprefix(" "))
                if line or not data:
                    continue
                value = "\n".join(data)
                data.clear()
                if value == "[DONE]":
                    if not finished:
                        raise MastraResponseError(
                            "Mastra ended without a successful finish."
                        )
                    return
                text, reached_finish = self._parse_sse_event(value, finished=finished)
                if text is not None:
                    yield text
                if reached_finish:
                    finished = True
            raise MastraResponseError(
                "Mastra stream ended before [DONE].", reason="unexpected_eof"
            )
