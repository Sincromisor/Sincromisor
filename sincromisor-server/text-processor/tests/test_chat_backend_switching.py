"""チャットバックエンド抽象・デプロイ時切替・話者ヘッダー伝播・設定検証を確認する。"""

import asyncio
import json
import sys
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Self
from urllib.parse import unquote

import msgpack
import pytest
from fastapi import WebSocketDisconnect
from pydantic import ValidationError
from sincro_models import (
    ChatHistory,
    ChatMessage,
    PipelineSpeculativeFailed,
    TextProcessorRequest,
    TextProcessorResult,
)
from starlette.testclient import TestClient
from text_processor.chat_backend import (
    DEFAULT_CHAT_BACKEND,
    DEFAULT_FAMILY_AGENT_ID,
    DEFAULT_MASTRA_AGENT_ID,
    DEFAULT_SPEAKER_ID,
    ChatBackendConfigurationError,
    ChatBackendKind,
    ChatTurnInput,
    encode_speaker_name_header,
    normalize_speaker_id,
)
from text_processor.chat_backend_factory import (
    create_chat_backend_client,
    create_chat_worker,
)
from text_processor.chat_worker import ChatTextProcessorWorker
from text_processor.mastra_client import MastraClient
from text_processor.models import TextProcessorProcessArgument
from text_processor.TextProcessor import PokeTextProcessorWorker
from text_processor.worker_client import WorkerClient


def _sse_event(kind: str, payload: dict[str, object] | None = None) -> bytes:
    return f"data: {json.dumps({'type': kind, 'payload': payload or {}})}\n\n".encode()


_FINISH = _sse_event("finish", {"stepResult": {"reason": "stop", "isContinued": False}})
_DONE = b"data: [DONE]\n\n"


def _make_args(
    *,
    chat_backend: ChatBackendKind = DEFAULT_CHAT_BACKEND,
    mastra_url: str = "http://agent-server:4111",
    mastra_token: str | None = "secret-token-value",
    mastra_agent_id: str = DEFAULT_MASTRA_AGENT_ID,
    family_agent_id: str = DEFAULT_FAMILY_AGENT_ID,
    worker_url: str = "",
    worker_model: str = "hermes-agent",
    worker_api_key: str = "",
    worker_stream_tool_progress: bool = False,
) -> TextProcessorProcessArgument:
    return TextProcessorProcessArgument(
        consul_agent_host="consul-agent",
        consul_agent_port=8500,
        log_file=None,
        host="127.0.0.1",
        port=8004,
        public_bind_host="text-processor",
        public_bind_port=8004,
        chat_backend=chat_backend,
        mastra_url=mastra_url,
        mastra_token=mastra_token,
        mastra_agent_id=mastra_agent_id,
        family_agent_id=family_agent_id,
        worker_url=worker_url,
        worker_model=worker_model,
        worker_api_key=worker_api_key,
        worker_stream_tool_progress=worker_stream_tool_progress,
    )


def _make_request(
    *,
    message: str = "ただいま",
    speaker_id: str = "member-taro",
    speaker_name: str = "太郎",
    confirmed: bool = True,
    attempt_id: int = 1,
) -> TextProcessorRequest:
    msg = ChatMessage(
        speech_id=1,
        message_type="user",
        speaker_id=speaker_id,
        speaker_name=speaker_name,
        message=message,
    )
    return TextProcessorRequest(
        session_id="session-family",
        attempt_id=attempt_id,
        confirmed=confirmed,
        history=ChatHistory(messages=[msg]),
        request_message=msg,
    )


@asynccontextmanager
async def _recording_mastra_server(
    chunks: list[bytes],
) -> AsyncIterator[tuple[str, list[tuple[str, dict[str, str], dict[str, object]]]]]:
    recorded: list[tuple[str, dict[str, str], dict[str, object]]] = []
    handlers: set[asyncio.Task[None]] = set()

    async def handle(
        reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        try:
            raw_head = (await reader.readuntil(b"\r\n\r\n")).decode("utf-8")
            lines = raw_head.split("\r\n")
            request_line = lines[0]
            path = request_line.split(" ", 2)[1]
            headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    key, val = line.split(":", 1)
                    headers[key.strip().lower()] = val.strip()
            size = int(headers.get("content-length", "0"))
            body = json.loads(await reader.readexactly(size))
            recorded.append((path, headers, body))
            writer.write(
                b"HTTP/1.1 200 OK\r\n"
                b"Content-Type: text/event-stream\r\n"
                b"Connection: close\r\n\r\n"
            )
            await writer.drain()
            for chunk in chunks:
                writer.write(chunk)
                await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    def connected(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        handlers.add(asyncio.create_task(handle(reader, writer)))

    server = await asyncio.start_server(connected, "127.0.0.1", 0)
    try:
        port = server.sockets[0].getsockname()[1]
        yield f"http://127.0.0.1:{port}", recorded
    finally:
        server.close()
        await server.wait_closed()
        for task in handlers:
            if not task.done():
                task.cancel()
        await asyncio.gather(*handlers, return_exceptions=True)


def test_argparse_defaults_and_env_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    """既定値はspecialistで、環境変数からfamilyやworker設定を切り替えられる。"""
    for key in (
        "SINCRO_CHAT_BACKEND",
        "SINCRO_PROCESSOR_FAMILY_AGENT_ID",
        "SINCRO_PROCESSOR_MASTRA_AGENT_ID",
        "SINCRO_PROCESSOR_WORKER_URL",
        "SINCRO_PROCESSOR_WORKER_MODEL",
        "SINCRO_PROCESSOR_WORKER_API_KEY",
        "SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("SINCRO_PROCESSOR_PUBLIC_BIND_HOST", "text-processor")
    monkeypatch.setattr(sys, "argv", ["TextProcessorProcess.py"])

    default_args = TextProcessorProcessArgument.argparse()
    assert default_args.chat_backend == "specialist"
    assert default_args.mastra_agent_id == "sincromisor-character"
    assert default_args.family_agent_id == "sincromisor-family"
    assert default_args.worker_url == ""
    assert default_args.worker_model == "hermes-agent"
    assert default_args.worker_api_key == ""
    assert default_args.worker_stream_tool_progress is False

    monkeypatch.setenv("SINCRO_CHAT_BACKEND", "family")
    monkeypatch.setenv("SINCRO_PROCESSOR_FAMILY_AGENT_ID", "custom-family-agent")
    family_args = TextProcessorProcessArgument.argparse()
    assert family_args.chat_backend == "family"
    assert family_args.family_agent_id == "custom-family-agent"

    monkeypatch.setenv("SINCRO_CHAT_BACKEND", "worker")
    monkeypatch.setenv("SINCRO_PROCESSOR_WORKER_URL", "http://hermes-agent:8642/")
    monkeypatch.setenv("SINCRO_PROCESSOR_WORKER_MODEL", "hermes-custom")
    monkeypatch.setenv("SINCRO_PROCESSOR_WORKER_API_KEY", "worker-secret")
    monkeypatch.setenv("SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS", "true")
    worker_args = TextProcessorProcessArgument.argparse()
    assert worker_args.chat_backend == "worker"
    assert worker_args.worker_url == "http://hermes-agent:8642/"
    assert worker_args.worker_model == "hermes-custom"
    assert worker_args.worker_api_key == "worker-secret"
    assert worker_args.worker_stream_tool_progress is True


@pytest.mark.parametrize("invalid_flag", ["", "maybe", "2"])
def test_argparse_rejects_invalid_worker_stream_tool_progress(
    monkeypatch: pytest.MonkeyPatch, invalid_flag: str
) -> None:
    """SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESSの不正な真偽値文字列を拒否する。"""
    monkeypatch.setenv("SINCRO_PROCESSOR_PUBLIC_BIND_HOST", "text-processor")
    monkeypatch.setenv("SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS", invalid_flag)
    monkeypatch.setattr(sys, "argv", ["TextProcessorProcess.py"])

    with pytest.raises(ValidationError, match="worker_stream_tool_progress"):
        TextProcessorProcessArgument.argparse()


@pytest.mark.parametrize("invalid_backend", ["", "   ", "unknown", "SPECIALIST"])
def test_argparse_rejects_unknown_chat_backend(
    monkeypatch: pytest.MonkeyPatch, invalid_backend: str
) -> None:
    """未知または空のSINCRO_CHAT_BACKENDは起動時の引数検証で拒否する。"""
    monkeypatch.setenv("SINCRO_PROCESSOR_PUBLIC_BIND_HOST", "text-processor")
    monkeypatch.setenv("SINCRO_CHAT_BACKEND", invalid_backend)
    monkeypatch.setattr(sys, "argv", ["TextProcessorProcess.py"])

    with pytest.raises(ValidationError, match="Unsupported chat backend"):
        TextProcessorProcessArgument.argparse()


def test_specialist_factory_preserves_existing_contract_without_speaker_headers(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """specialist選択時は既存エージェントへ接続し、話者ヘッダーを付けずbackendログを残す。"""
    caplog.set_level("INFO", logger="sincro.MastraClient")
    chunks = [_sse_event("text-delta", {"text": "こんにちは。"}), _FINISH, _DONE]

    async def run() -> None:
        async with _recording_mastra_server(chunks) as (url, recorded):
            worker = create_chat_worker(
                _make_args(chat_backend="specialist", mastra_url=url)
            )
            assert worker.supports_speculative is True
            assert isinstance(worker.chat_client, MastraClient)
            assert worker.chat_client.backend_kind == "specialist"
            async with worker.chat_client:
                results = [
                    result.model_copy(deep=True)
                    async for result in worker.process_async(_make_request())
                ]
            assert results[-1].end_of_response is True
            assert results[-1].response_message.message == "こんにちは。"
            assert len(recorded) == 1
            path, headers, body = recorded[0]
            assert path == "/api/agents/sincromisor-character/stream"
            assert headers["authorization"] == "Bearer secret-token-value"
            assert "x-sincro-speaker-id" not in headers
            assert "x-sincro-speaker-name" not in headers
            assert body["memory"] == {
                "resource": "sincromisor-local",
                "thread": "sincromisor:session-family",
            }

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.MastraClient" and isinstance(record.msg, dict)
    ]
    stream_event = next(e for e in events if e["event"] == "agent_stream")
    assert stream_event["backend"] == "specialist"
    assert stream_event["ttft_ms"] is not None
    assert "secret-token-value" not in str(events)
    assert "こんにちは" not in str(events)


def test_family_factory_targets_family_agent_and_propagates_speaker_headers(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """family選択時は家族エージェントへ接続し、話者IDとURLエンコード済み表示名を送る。"""
    caplog.set_level("INFO", logger="sincro.MastraClient")
    chunks = [_sse_event("text-delta", {"text": "おかえりなさい。"}), _FINISH, _DONE]

    async def run() -> None:
        async with _recording_mastra_server(chunks) as (url, recorded):
            worker = create_chat_worker(
                _make_args(
                    chat_backend="family",
                    mastra_url=url,
                    family_agent_id="sincromisor-family",
                )
            )
            assert worker.supports_speculative is True
            async with worker.chat_client:
                results = [
                    result.model_copy(deep=True)
                    async for result in worker.process_async(
                        _make_request(
                            speaker_id="family:taro_01",
                            speaker_name="太郎 お兄ちゃん",
                        )
                    )
                ]
            assert results[-1].end_of_response is True
            assert results[-1].response_message.message == "おかえりなさい。"
            assert len(recorded) == 1
            path, headers, _ = recorded[0]
            assert path == "/api/agents/sincromisor-family/stream"
            assert headers["x-sincro-speaker-id"] == "family:taro_01"
            assert unquote(headers["x-sincro-speaker-name"]) == "太郎 お兄ちゃん"
            # HTTPヘッダーへ生の非ASCII文字や改行が混入していないことも確認する。
            headers["x-sincro-speaker-name"].encode("ascii")

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.MastraClient" and isinstance(record.msg, dict)
    ]
    stream_event = next(e for e in events if e["event"] == "agent_stream")
    assert stream_event["backend"] == "family"
    assert stream_event["ttft_ms"] is not None
    assert "おかえりなさい" not in str(events)
    assert "secret-token-value" not in str(events)


@pytest.mark.parametrize(
    ("raw_id", "raw_name", "expected_id", "expect_name_header"),
    [
        ("", "", DEFAULT_SPEAKER_ID, False),
        ("   ", "   ", DEFAULT_SPEAKER_ID, False),
        ("user", "利用者", DEFAULT_SPEAKER_ID, True),
        ("anonymous", "", DEFAULT_SPEAKER_ID, False),
        ("bad id\r\ninject", "太郎\r\n改行", DEFAULT_SPEAKER_ID, True),
        ("a" * 65, "名前", DEFAULT_SPEAKER_ID, True),
        ("member_1:home-a", "花子", "member_1:home-a", True),
    ],
)
def test_family_speaker_normalization_and_header_omission(
    raw_id: str,
    raw_name: str,
    expected_id: str,
    expect_name_header: bool,
) -> None:
    """未設定・空値・汎用値・不正文字の話者情報は既定ユーザーへ安全に正規化される。"""
    assert normalize_speaker_id(raw_id) == expected_id
    encoded_name = encode_speaker_name_header(raw_name)
    assert (encoded_name is not None) is expect_name_header
    if encoded_name is not None:
        encoded_name.encode("ascii")
        assert "\r" not in unquote(encoded_name)
        assert "\n" not in unquote(encoded_name)

    chunks = [_sse_event("text-delta", {"text": "はい。"}), _FINISH, _DONE]

    async def run() -> None:
        async with _recording_mastra_server(chunks) as (url, recorded):
            worker = create_chat_worker(
                _make_args(chat_backend="family", mastra_url=url)
            )
            async with worker.chat_client:
                async for _ in worker.process_async(
                    _make_request(speaker_id=raw_id, speaker_name=raw_name)
                ):
                    pass
            _, headers, _ = recorded[0]
            assert headers["x-sincro-speaker-id"] == expected_id
            if expect_name_header:
                assert "x-sincro-speaker-name" in headers
            else:
                assert "x-sincro-speaker-name" not in headers

    asyncio.run(run())


@pytest.mark.parametrize(
    ("kwargs", "expected_message"),
    [
        ({"chat_backend": "specialist", "mastra_token": None}, "Mastra token"),
        ({"chat_backend": "specialist", "mastra_token": "   "}, "Mastra token"),
        ({"chat_backend": "specialist", "mastra_url": ""}, "Mastra URL"),
        ({"chat_backend": "specialist", "mastra_agent_id": ""}, "Mastra agent ID"),
        ({"chat_backend": "family", "mastra_token": None}, "Mastra token"),
        ({"chat_backend": "family", "mastra_url": "  "}, "Mastra URL"),
        ({"chat_backend": "family", "family_agent_id": " "}, "Family agent ID"),
        ({"chat_backend": "worker", "worker_url": ""}, "Worker URL is required"),
        ({"chat_backend": "worker", "worker_url": "   "}, "Worker URL is required"),
        (
            {"chat_backend": "worker", "worker_url": "ftp://secret-host:8642"},
            "valid http or https base URL",
        ),
        (
            {
                "chat_backend": "worker",
                "worker_url": "http://hermes-agent:8642?token=secret",
            },
            "valid http or https base URL",
        ),
        (
            {
                "chat_backend": "worker",
                "worker_url": "http://hermes-agent:8642",
                "worker_model": "   ",
            },
            "Worker model",
        ),
    ],
)
def test_factory_rejects_missing_or_invalid_config(
    kwargs: dict[str, object], expected_message: str
) -> None:
    """選択バックエンドの必須設定不足や不正URLを秘密情報を含めず明示エラーで拒否する。"""
    args = _make_args().model_copy(update=kwargs)
    with pytest.raises(ChatBackendConfigurationError, match=expected_message) as exc:
        create_chat_backend_client(args)
    assert "secret-token-value" not in str(exc.value)
    assert "secret-host" not in str(exc.value)
    assert "token=secret" not in str(exc.value)


def test_worker_factory_builds_non_speculative_worker_client() -> None:
    """worker選択時はMastraトークンなしでもWorkerClientを生成し、投機生成を無効化する。"""
    worker = create_chat_worker(
        _make_args(
            chat_backend="worker",
            mastra_token=None,
            worker_url="http://hermes-agent:8642/",
            worker_model="hermes-agent",
            worker_api_key="worker-api-secret",
            worker_stream_tool_progress=False,
        )
    )
    assert worker.supports_speculative is False
    assert isinstance(worker.chat_client, WorkerClient)
    assert worker.chat_client.backend_kind == "worker"
    assert worker.chat_client.url == "http://hermes-agent:8642/v1/chat/completions"
    assert worker.chat_client.stream_tool_progress is False


def test_factory_rejects_unknown_backend_directly() -> None:
    """引数モデル検証をバイパスした未知バックエンド指定もファクトリ境界で拒否する。"""
    args = _make_args().model_copy(update={"chat_backend": "legacy-unknown"})
    with pytest.raises(ChatBackendConfigurationError, match="Unsupported chat backend"):
        create_chat_backend_client(args)


def test_non_speculative_backend_rejects_unconfirmed_requests() -> None:
    """supports_speculative=Falseのクライアントでは暫定投機要求を実行せず確定要求だけ処理する。"""

    class _NonSpeculativeClient:
        backend_kind: ChatBackendKind = "worker"
        supports_speculative: bool = False

        def __init__(self) -> None:
            self.turns: list[ChatTurnInput] = []

        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(
            self, exc_type: object, exc_val: object, exc_tb: object, /
        ) -> None:
            return None

        async def stream_turn(self, turn: ChatTurnInput) -> AsyncGenerator[str]:
            self.turns.append(turn)
            yield "確定回答です。"

        async def commit_speculative(
            self, session_id: str, speculative_id: str
        ) -> bool:
            return False

        async def discard_speculative(
            self, session_id: str, speculative_id: str
        ) -> bool:
            return False

    class _Socket:
        def __init__(self, frames: list[bytes]) -> None:
            self._frames = list(frames)
            self.sent: list[TextProcessorResult] = []
            self.failures: list[PipelineSpeculativeFailed] = []

        async def receive_bytes(self) -> bytes:
            if self._frames:
                return self._frames.pop(0)
            raise WebSocketDisconnect(1000)

        async def send_bytes(self, pack: bytes) -> None:
            if msgpack.unpackb(pack).get("control") == "speculative_failed":
                self.failures.append(PipelineSpeculativeFailed.from_msgpack(pack))
            else:
                self.sent.append(TextProcessorResult.from_msgpack(pack))

    async def run() -> None:
        client = _NonSpeculativeClient()
        worker = ChatTextProcessorWorker(client)
        assert worker.supports_speculative is False
        socket = _Socket(
            [
                _make_request(
                    message="暫定発話", confirmed=False, attempt_id=1
                ).to_msgpack(),
                _make_request(
                    message="確定発話", confirmed=True, attempt_id=2
                ).to_msgpack(),
            ]
        )
        with pytest.raises(WebSocketDisconnect):
            await worker.communicate(socket)
        assert [(f.reason, f.attempt_id) for f in socket.failures] == [("failed", 1)]
        assert [turn.query for turn in client.turns] == ["確定発話"]
        assert socket.sent[-1].attempt_id == 2
        assert socket.sent[-1].end_of_response is True
        assert socket.sent[-1].response_message.message == "確定回答です。"

    asyncio.run(run())


def test_sincro_endpoint_unaffected_when_chat_config_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """chat設定が未完（トークンなし・worker指定）でもsincroエンドポイントは正常動作する。"""
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1]))
    from TextProcessorProcess import TextProcessorProcess

    monkeypatch.setattr(
        PokeTextProcessorWorker.pokeText, "convert", lambda text: iter([text])
    )
    args = _make_args(chat_backend="worker", mastra_token=None)
    app = TextProcessorProcess(args=args).create_app(
        PokeTextProcessorWorker, create_chat_worker
    )

    with TestClient(app) as client:
        status_res = client.get("/api/v1/TextProcessor/statuses")
        assert status_res.status_code == 200
        assert status_res.json()["worker_type"] == "TextProcessor"

        with client.websocket_connect("/api/v1/TextProcessor/sincro") as ws:
            ws.send_bytes(_make_request(message="こんにちは").to_msgpack())
            first = TextProcessorResult.from_msgpack(ws.receive_bytes())
            final = TextProcessorResult.from_msgpack(ws.receive_bytes())
            assert first.voice_text == "こんにちは"
            assert final.end_of_response is True

        # 一方で /chat は設定不備により接続失敗（切断）する。
        with (
            client.websocket_connect("/api/v1/TextProcessor/chat") as ws,
            pytest.raises(Exception),  # noqa: B017, PT011  # reason: StarletteのWebSocket切断例外は実装詳細に依存する。
        ):
            ws.receive_bytes()
