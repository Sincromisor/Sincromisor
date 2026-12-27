"""初回本文と句送信の時刻を要求ごとに検証する。"""

import asyncio
from importlib import import_module

import pytest
from fastapi import WebSocketDisconnect
from sincro_models import TextProcessorResult
from test_mastra_stream import _request
from text_processor.mastra_client import MastraClient, MastraResponseError
from text_processor.mastra_worker import MastraTextProcessorWorker


@pytest.mark.parametrize("outcome", ["success", "empty", "failed", "cancelled"])
def test_token_latency(monkeypatch, caplog, outcome):
    monkeypatch.setenv("SINCRO_LOG_CONVERSATION_ENABLED", "false")
    caplog.set_level("INFO")
    now = 10.0
    for name in ("mastra_client", "TextProcessor.TextProcessorWorker"):
        monkeypatch.setattr(
            import_module(f"text_processor.{name}"), "perf_counter", lambda: now
        )

    async def chat(*_args):
        nonlocal now
        now += 0.01
        yield ""
        if outcome == "failed":
            raise MastraResponseError("private error")
        if outcome == "cancelled":
            raise asyncio.CancelledError
        if outcome == "success":
            now += 0.02
            yield "秘密の"
            now += 0.07
            yield "回答。"

    monkeypatch.setattr(MastraClient, "_chat", chat)
    worker = MastraTextProcessorWorker("http://unused", "test-token", "agent")

    async def run():
        complete = asyncio.Event()

        class Socket:
            received = False

            async def receive_bytes(self):
                if not self.received:
                    self.received = True
                    return _request().to_msgpack()
                await complete.wait()
                raise WebSocketDisconnect

            async def send_bytes(self, pack):
                if TextProcessorResult.from_msgpack(pack).end_of_response:
                    complete.set()

        with pytest.raises(
            (WebSocketDisconnect, MastraResponseError, asyncio.CancelledError)
        ):
            await worker.communicate(Socket())

    asyncio.run(run())
    events = [r.msg for r in caplog.records if isinstance(r.msg, dict)]
    agent = next(e for e in events if e["event"] == "agent_stream")
    processing = next(e for e in events if e["event"] == "conversation_processing")
    assert agent["backend"] == "specialist"
    for event in (agent, processing):
        assert event["outcome"] == ("success" if outcome == "empty" else outcome)
        assert "text" not in event
        if outcome == "success":
            assert event["ttft_ms"] == pytest.approx(30)
        else:
            assert event["ttft_ms"] is None
    if outcome == "success":
        assert processing["response_time"] == pytest.approx(0.1)
    assert "秘密の" not in str(events)
    assert "新しい質問" not in str(events)
    assert "test-token" not in str(events)
