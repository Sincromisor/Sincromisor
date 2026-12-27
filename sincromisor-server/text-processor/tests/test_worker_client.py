"""OpenAI互換workerバックエンド（hermes-agent向け）のSSE配信・異常終端・取消・投機抑止を検証する。"""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace

import msgpack
import pytest
from fastapi import WebSocketDisconnect
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import (
    ChatHistory,
    ChatMessage,
    PipelineCancelControl,
    PipelineSpeculativeFailed,
    TextProcessorRequest,
    TextProcessorResult,
)
from text_processor.chat_backend import ChatBackendConfigurationError
from text_processor.chat_worker import ChatTextProcessorWorker
from text_processor.worker_client import (
    WorkerClient,
    WorkerClientConfig,
    WorkerResponseError,
    validate_worker_base_url,
)

_DONE = b"data: [DONE]\n\n"


def _chunk(
    *,
    content: str | None = None,
    finish_reason: str | None = None,
    extra_delta: dict[str, object] | None = None,
) -> bytes:
    delta: dict[str, object] = {}
    if content is not None:
        delta["content"] = content
    if extra_delta:
        delta.update(extra_delta)
    payload = {
        "id": "chatcmpl-test",
        "object": "chat.completion.chunk",
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}],
    }
    return f"data: {json.dumps(payload)}\n\n".encode()


def _request(
    *,
    message: str = "天気と予定を確認して",
    session_id: str = "session-worker-1",
    confirmed: bool = True,
    attempt_id: int = 1,
) -> TextProcessorRequest:
    msg = ChatMessage(
        speech_id=1,
        message_type="user",
        speaker_id="user",
        speaker_name="利用者",
        message=message,
    )
    return TextProcessorRequest(
        session_id=session_id,
        attempt_id=attempt_id,
        confirmed=confirmed,
        history=ChatHistory(messages=[msg]),
        request_message=msg,
    )


@asynccontextmanager
async def _mock_worker_server(
    chunks: list[bytes],
    *,
    status: int = 200,
    hold: bool = False,
    interval: float = 0.0,
) -> AsyncIterator[
    tuple[
        str,
        list[tuple[str, dict[str, str], dict[str, object]]],
        asyncio.Event,
    ]
]:
    recorded: list[tuple[str, dict[str, str], dict[str, object]]] = []
    disconnected = asyncio.Event()
    handlers: set[asyncio.Task[None]] = set()

    async def handle(
        reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        try:
            raw_head = (await reader.readuntil(b"\r\n\r\n")).decode("utf-8")
            lines = raw_head.split("\r\n")
            path = lines[0].split(" ", 2)[1]
            headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    key, val = line.split(":", 1)
                    headers[key.strip().lower()] = val.strip()
            size = int(headers.get("content-length", "0"))
            body = json.loads(await reader.readexactly(size))
            recorded.append((path, headers, body))
            writer.write(
                f"HTTP/1.1 {status} Test\r\n"
                "Content-Type: text/event-stream\r\n"
                "Connection: close\r\n\r\n".encode()
            )
            await writer.drain()
            for chunk in chunks:
                if interval > 0:
                    await asyncio.sleep(interval)
                writer.write(chunk)
                await writer.drain()
            if hold:
                assert await reader.read() == b""
                disconnected.set()
        finally:
            writer.close()
            await writer.wait_closed()

    def connected(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        handlers.add(asyncio.create_task(handle(reader, writer)))

    server = await asyncio.start_server(connected, "127.0.0.1", 0)
    try:
        port = server.sockets[0].getsockname()[1]
        yield f"http://127.0.0.1:{port}", recorded, disconnected
    finally:
        server.close()
        await server.wait_closed()
        for task in handlers:
            if not task.done():
                task.cancel()
        results = await asyncio.gather(*handlers, return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException) and not isinstance(
                result, asyncio.CancelledError
            ):
                raise result


@pytest.mark.parametrize(
    ("api_key", "stream_tool_progress", "trailing_slash"),
    [
        ("super-secret-worker-key", False, True),
        (None, True, False),
        ("", False, False),
    ],
)
def test_worker_normal_streaming_headers_payload_and_diagnostics(
    caplog: pytest.LogCaptureFixture,
    api_key: str | None,
    stream_tool_progress: bool,
    trailing_slash: bool,
) -> None:
    """正常SSEの本文抽出・句分割・認証ヘッダー・セッション識別・診断ログと秘匿性を検証する。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")
    chunks = [
        b": keep-alive\n\n",
        _chunk(content="", extra_delta={"role": "assistant"}),
        _chunk(
            extra_delta={
                "tool_calls": [{"id": "call_1", "function": {"name": "search"}}],
                "reasoning_content": "内部思考は読まない",
            }
        ),
        _chunk(content="^2こんにちは。"),
        _chunk(content="確認が終わりました。", finish_reason="stop"),
        b'data: {"choices":[],"usage":{"total_tokens":42}}\n\n',
        _DONE,
    ]

    async def run() -> None:
        async with _mock_worker_server(chunks) as (url, recorded, _):
            base_url = f"{url}/" if trailing_slash else url
            client = WorkerClient(
                WorkerClientConfig(
                    base_url=base_url,
                    model="hermes-agent",
                    api_key=api_key,
                    stream_tool_progress=stream_tool_progress,
                )
            )
            worker = ChatTextProcessorWorker(client)
            assert worker.supports_speculative is False
            async with client:
                results = [
                    result.model_copy(deep=True)
                    async for result in worker.process_async(_request())
                ]

            expected = "こんにちは。確認が終わりました。"
            assert "".join(r.voice_text or "" for r in results) == expected
            assert results[-1].response_message.message == expected
            assert results[-1].response_message.expression_code == 2
            assert sum(r.end_of_response for r in results) == 1

            assert len(recorded) == 1
            path, headers, body = recorded[0]
            assert path == "/v1/chat/completions"
            assert headers["accept"] == "text/event-stream"
            assert headers["x-session-id"] == "session-worker-1"
            if api_key:
                assert headers["authorization"] == f"Bearer {api_key}"
            else:
                assert "authorization" not in headers
            assert body == {
                "model": "hermes-agent",
                "messages": [{"role": "user", "content": "天気と予定を確認して"}],
                "stream": True,
                "stream_tool_progress": stream_tool_progress,
                "user": "sincromisor:session-worker-1",
            }

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    assert len(events) == 1
    event = events[0]
    assert event["event"] == "agent_stream"
    assert event["peer"] == "worker"
    assert event["backend"] == "worker"
    assert event["outcome"] == "success"
    assert event["http_status"] == 200
    assert event["finish_reason"] == "stop"
    assert event["speculative"] is False
    assert isinstance(event["ttft_ms"], float)
    assert "super-secret-worker-key" not in str(events)
    assert "こんにちは" not in str(events)
    assert "127.0.0.1" not in str(events)


@pytest.mark.parametrize(
    ("ending", "expected_reason", "expected_finish_reason"),
    [
        ([], "unexpected_eof", None),
        ([_chunk(finish_reason="stop")], "unexpected_eof", "stop"),
        ([_DONE], "invalid_stream", None),
        ([_chunk(finish_reason="length"), _DONE], "length", "length"),
        (
            [_chunk(finish_reason="content_filter"), _DONE],
            "content_filter",
            "content_filter",
        ),
        (
            [_chunk(finish_reason="tool_calls"), _DONE],
            "invalid_finish_reason",
            "tool_calls",
        ),
        (
            [b'data: {"error":{"message":"secret-upstream-error"}}\n\n', _DONE],
            "remote_error",
            None,
        ),
        ([b"data: not-json-secret-body\n\n", _DONE], "invalid_data", None),
        (
            [b'data: {"choices":[{"delta":{"content":123}}]}\n\n', _DONE],
            "invalid_data",
            None,
        ),
        ([b'data: {"id":"no-choices"}\n\n', _DONE], "invalid_stream", None),
        (
            [_chunk(finish_reason="stop"), _chunk(content="余分"), _DONE],
            "invalid_stream",
            "stop",
        ),
    ],
)
def test_worker_abnormal_streams_never_finalize_or_leak_body(
    caplog: pytest.LogCaptureFixture,
    ending: list[bytes],
    expected_reason: str,
    expected_finish_reason: str | None,
) -> None:
    """length・エラー・途中EOF・不正JSONでは保留末尾を確定せず、本文とエラー詳細を露出しない。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")

    async def run() -> None:
        chunks = [_chunk(content="途中。保留中の未完"), *ending]
        async with _mock_worker_server(chunks) as (url, _, _):
            client = WorkerClient(
                WorkerClientConfig(
                    base_url=url,
                    api_key="secret-api-token",
                )
            )
            worker = ChatTextProcessorWorker(client)
            async with client:
                delivered: list[TextProcessorResult] = []

                async def consume() -> None:
                    async for result in worker.process_async(_request()):
                        delivered.append(result.model_copy(deep=True))

                with pytest.raises(WorkerResponseError) as exc_info:
                    await consume()
                assert all(not r.end_of_response for r in delivered)
                assert all(
                    "保留中の未完" not in (r.voice_text or "") for r in delivered
                )
                err_text = str(exc_info.value)
                assert "secret-upstream-error" not in err_text
                assert "not-json-secret-body" not in err_text
                assert "secret-api-token" not in err_text
                assert "127.0.0.1" not in err_text

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    event = events[-1]
    assert event["outcome"] == "failed"
    assert event["stage"] == "stream"
    assert event["reason"] == expected_reason
    assert event["finish_reason"] == expected_finish_reason
    assert "secret-upstream-error" not in str(events)
    assert "not-json-secret-body" not in str(events)
    assert "secret-api-token" not in str(events)
    assert "127.0.0.1" not in str(events)


@pytest.mark.parametrize(
    ("status", "expected_reason"),
    [(401, "permission_denied"), (503, "http_failure")],
)
def test_worker_http_errors_hide_url_and_api_key(
    caplog: pytest.LogCaptureFixture, status: int, expected_reason: str
) -> None:
    """HTTP 4xx/5xx時はhttp_statusと原因のみを記録し、URL・APIキーを露出しない。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")

    async def run() -> None:
        async with _mock_worker_server([], status=status) as (url, _, _):
            client = WorkerClient(
                WorkerClientConfig(
                    base_url=url,
                    api_key="secret-bearer-token",
                )
            )
            async with client:
                with pytest.raises(WorkerResponseError) as exc_info:
                    _ = [text async for text in client.chat("質問", "sess-http")]
                assert exc_info.value.status == status
                assert "127.0.0.1" not in str(exc_info.value)
                assert "secret-bearer-token" not in str(exc_info.value)

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    event = events[-1]
    assert event["outcome"] == "failed"
    assert event["stage"] == "http"
    assert event["http_status"] == status
    assert event["reason"] == expected_reason
    assert event["ttft_ms"] is None
    assert "127.0.0.1" not in str(events)
    assert "secret-bearer-token" not in str(events)


def test_worker_timeout_and_keepalive_tool_wait(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """無受信タイムアウトでHTTP切断し、SSE keepaliveが続くツール待ちは総時間で打ち切らない。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")

    async def run() -> None:
        async with _mock_worker_server([], hold=True) as (url, _, disconnected):
            client = WorkerClient(
                WorkerClientConfig(base_url=url, timeout_seconds=0.05)
            )
            async with client:
                with pytest.raises(TimeoutError):
                    _ = [text async for text in client.chat("質問", "sess-timeout")]
            await asyncio.wait_for(disconnected.wait(), timeout=1.0)

        keepalive_chunks = [
            b": keep-alive\n\n",
            b": keep-alive\n\n",
            b": keep-alive\n\n",
            b": keep-alive\n\n",
            _chunk(content="完了。"),
            _chunk(finish_reason="stop"),
            _DONE,
        ]
        async with _mock_worker_server(keepalive_chunks, interval=0.02) as (url, _, _):
            client = WorkerClient(
                WorkerClientConfig(base_url=url, timeout_seconds=0.05)
            )
            async with client:
                texts = [text async for text in client.chat("質問", "sess-keepalive")]
                assert texts == ["完了。"]

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    assert events[0]["outcome"] == "failed"
    assert events[0]["reason"] == "timeout"
    assert events[1]["outcome"] == "success"
    assert events[1]["finish_reason"] == "stop"


def test_worker_barge_in_cancel_closes_http_and_continues(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Barge-in取消で進行中のHTTPストリームを切断し、接続維持のまま次の確定要求を処理する。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")

    async def run() -> None:
        incoming: asyncio.Queue[bytes] = asyncio.Queue()
        received: asyncio.Queue[TextProcessorResult] = asyncio.Queue()

        async def receive() -> bytes:
            return await incoming.get()

        async def send(pack: bytes) -> None:
            received.put_nowait(TextProcessorResult.from_msgpack(pack))

        async with _mock_worker_server([_chunk(content="途中応答。")], hold=True) as (
            url,
            recorded,
            disconnected,
        ):
            worker = ChatTextProcessorWorker(
                WorkerClient(WorkerClientConfig(base_url=url))
            )
            ws = SimpleNamespace(receive_bytes=receive, send_bytes=send)
            task = asyncio.create_task(worker.communicate(ws))
            try:
                async with asyncio.timeout(5.0):
                    req = _request(attempt_id=1)
                    incoming.put_nowait(req.to_msgpack())
                    first = await received.get()
                    assert first.voice_text == "途中応答。"
                    assert not first.end_of_response

                    incoming.put_nowait(
                        PipelineCancelControl(
                            control="cancel",
                            session_id=req.session_id,
                            speech_id=1,
                            attempt_id=1,
                            reason="barge_in",
                        ).to_msgpack()
                    )
                    await disconnected.wait()
                    assert not task.done()

                    incoming.put_nowait(
                        _request(message="次の質問", attempt_id=2).to_msgpack()
                    )
                    second = await received.get()
                    assert second.attempt_id == 2
                    assert len(recorded) == 2
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    assert any(
        e["event"] == "agent_stream"
        and e["backend"] == "worker"
        and e["outcome"] == "cancelled"
        and e["reason"] == "cancelled"
        for e in events
    )


def test_worker_disconnect_closes_http_and_session() -> None:
    """WebSocket切断時にworkerのHTTPストリームとClientSessionを確実に解放する。"""

    async def run() -> None:
        sent = asyncio.Event()

        class _Socket:
            calls = 0

            async def receive_bytes(self) -> bytes:
                self.calls += 1
                if self.calls == 1:
                    return _request().to_msgpack()
                await sent.wait()
                raise WebSocketDisconnect(1000)

            async def send_bytes(self, pack: bytes) -> None:
                result = TextProcessorResult.from_msgpack(pack)
                assert result.voice_text == "途中。"
                assert not result.end_of_response
                sent.set()

        async with _mock_worker_server([_chunk(content="途中。保留中")], hold=True) as (
            url,
            _,
            disconnected,
        ):
            client = WorkerClient(WorkerClientConfig(base_url=url))
            worker = ChatTextProcessorWorker(client)
            diagnostic = WebSocketDiagnostics(worker.logger)
            with pytest.raises(WebSocketDisconnect):
                await asyncio.wait_for(worker.communicate(_Socket(), diagnostic), 2.0)
            await asyncio.wait_for(disconnected.wait(), 1.0)
            assert client.session is not None
            assert client.session.closed

    asyncio.run(run())


def test_worker_rejects_speculative_requests_without_http_calls() -> None:
    """supports_speculative=Falseによりconfirmed=Falseの投機要求ではHTTP要求を一切送らない。"""

    async def run() -> None:
        chunks = [_chunk(content="確定応答です。"), _chunk(finish_reason="stop"), _DONE]
        async with _mock_worker_server(chunks) as (url, recorded, _):
            client = WorkerClient(WorkerClientConfig(base_url=url))
            worker = ChatTextProcessorWorker(client)
            assert worker.supports_speculative is False
            assert await client.commit_speculative("s", "s:1") is False
            assert await client.discard_speculative("s", "s:1") is False

            class _Socket:
                def __init__(self, frames: list[bytes]) -> None:
                    self._frames = list(frames)
                    self.sent: list[TextProcessorResult] = []
                    self.failures: list[PipelineSpeculativeFailed] = []
                    self.complete = asyncio.Event()

                async def receive_bytes(self) -> bytes:
                    if self._frames:
                        return self._frames.pop(0)
                    await self.complete.wait()
                    raise WebSocketDisconnect(1000)

                async def send_bytes(self, pack: bytes) -> None:
                    if msgpack.unpackb(pack).get("control") == "speculative_failed":
                        self.failures.append(
                            PipelineSpeculativeFailed.from_msgpack(pack)
                        )
                        return
                    result = TextProcessorResult.from_msgpack(pack)
                    self.sent.append(result)
                    if result.end_of_response:
                        self.complete.set()

            ws = _Socket(
                [
                    _request(
                        message="暫定の危険なツール操作",
                        confirmed=False,
                        attempt_id=1,
                    ).to_msgpack(),
                    _request(
                        message="確定発話",
                        confirmed=True,
                        attempt_id=2,
                    ).to_msgpack(),
                ]
            )
            with pytest.raises(WebSocketDisconnect):
                await worker.communicate(ws)

            assert [(f.reason, f.attempt_id, f.speech_id) for f in ws.failures] == [
                ("failed", 1, _request().request_message.speech_id)
            ]
            assert len(recorded) == 1
            assert recorded[0][2]["messages"] == [
                {"role": "user", "content": "確定発話"}
            ]
            assert ws.sent[-1].attempt_id == 2
            assert ws.sent[-1].end_of_response is True
            assert ws.sent[-1].response_message.message == "確定応答です。"

    asyncio.run(run())


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "   ",
        "hermes-agent:8642",
        "ws://hermes-agent:8642",
        "http://",
        "http://hermes-agent:notaport",
        "http://hermes-agent:8642?key=secret",
        "http://hermes-agent:8642#frag",
        "http://hermes-agent:8642\nX-Inject: 1",
    ],
)
def test_validate_worker_base_url_rejects_invalid_values(bad_url: str) -> None:
    """不正なworker URLをURL本体を含めない例外で拒否する。"""
    with pytest.raises(ChatBackendConfigurationError) as exc_info:
        validate_worker_base_url(bad_url)
    assert "secret" not in str(exc_info.value)
    assert "hermes-agent" not in str(exc_info.value)


def test_worker_connection_failure_hides_url_and_api_key(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """接続不能時もURLとAPIキーを例外・診断ログへ露出せずconnection_failedとして分類する。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")

    async def run() -> None:
        # 起動直後に閉じたローカルポートへ接続し、確実に接続拒否を発生させる。
        server = await asyncio.start_server(lambda _r, _w: None, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        server.close()
        await server.wait_closed()

        client = WorkerClient(
            WorkerClientConfig(
                base_url=f"http://127.0.0.1:{port}",
                api_key="secret-conn-token",
            )
        )
        async with client:
            with pytest.raises(WorkerResponseError) as exc_info:
                _ = [text async for text in client.chat("質問", "sess-conn")]
            assert exc_info.value.reason == "connection_failed"
            assert "127.0.0.1" not in str(exc_info.value)
            assert "secret-conn-token" not in str(exc_info.value)

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    event = events[-1]
    assert event["outcome"] == "failed"
    assert event["stage"] == "http"
    assert event["reason"] == "connection_failed"
    assert event["ttft_ms"] is None
    assert "127.0.0.1" not in str(events)
    assert "secret-conn-token" not in str(events)


def test_worker_ttft_ms_null_on_empty_and_preserved_after_first_token(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """空応答ではttft_ms=None、初回本文後の失敗では計測済みttft_msを保持する。"""
    caplog.set_level("INFO", logger="sincro.WorkerClient")

    async def run() -> None:
        empty_chunks = [_chunk(content=""), _chunk(finish_reason="stop"), _DONE]
        async with (
            _mock_worker_server(empty_chunks) as (url, _, _),
            WorkerClient(WorkerClientConfig(base_url=url)) as client,
        ):
            assert [text async for text in client.chat("空応答", "sess-empty")] == []

        partial_fail_chunks = [
            _chunk(content="先頭。"),
            _chunk(finish_reason="length"),
            _DONE,
        ]
        async with (
            _mock_worker_server(partial_fail_chunks) as (url, _, _),
            WorkerClient(WorkerClientConfig(base_url=url)) as client,
        ):
            with pytest.raises(WorkerResponseError):
                _ = [text async for text in client.chat("途中失敗", "sess-fail")]

    asyncio.run(run())
    events = [
        record.msg
        for record in caplog.records
        if record.name == "sincro.WorkerClient" and isinstance(record.msg, dict)
    ]
    assert events[0]["outcome"] == "success"
    assert events[0]["ttft_ms"] is None
    assert events[1]["outcome"] == "failed"
    assert events[1]["reason"] == "length"
    assert isinstance(events[1]["ttft_ms"], float)


@pytest.mark.parametrize(
    "suffix", ["", "/", "/v1", "/v1/", "/v1/chat/completions", "/v1/chat/completions/"]
)
def test_worker_endpoint_url_normalization(suffix: str) -> None:
    client = WorkerClient(
        WorkerClientConfig(base_url="http://hermes-agent:8642" + suffix)
    )
    assert client.url == "http://hermes-agent:8642/v1/chat/completions"
