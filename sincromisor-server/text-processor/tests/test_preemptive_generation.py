"""投機的LLM生成のTextProcessorワーカー制御（昇格・commit/discard直列化・生成失敗フォールバック）を検証する。"""

import asyncio
from collections.abc import AsyncGenerator, Callable

import pytest
from fastapi import WebSocketDisconnect
from sincro_models import (
    ChatHistory,
    ChatMessage,
    PipelineCancelControl,
    PipelineCommitControl,
    PipelineSpeculativeFailed,
    TextProcessorRequest,
    TextProcessorResult,
)
from text_processor.mastra_client import MastraResponseError
from text_processor.TextProcessor.TextProcessorWorker import TextProcessorWorker


class _FakeWebSocket:
    def __init__(self, incoming: list[bytes]) -> None:
        self._queue: asyncio.Queue[bytes | None] = asyncio.Queue()
        for item in incoming:
            self._queue.put_nowait(item)
        self.sent: list[bytes] = []

    def push(self, data: bytes | None) -> None:
        self._queue.put_nowait(data)

    async def receive_bytes(self) -> bytes:
        item = await self._queue.get()
        if item is None:
            raise WebSocketDisconnect(1000)
        return item

    async def send_bytes(self, data: bytes) -> None:
        self.sent.append(data)


async def _wait_sent(
    ws: _FakeWebSocket,
    task: asyncio.Task[None],
    count: int,
    timeout: float = 2.0,
) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while len(ws.sent) < count:
        if task.done():
            task.result()
            raise AssertionError(f"worker exited early with {len(ws.sent)} frames")
        if loop.time() >= deadline:
            raise TimeoutError(
                f"timed out waiting for {count} frames (got {len(ws.sent)})"
            )
        await asyncio.sleep(0.01)


def _request(
    *,
    session_id: str = "sess-1",
    speech_id: int = 1,
    sequence_id: int = 1,
    attempt_id: int = 1,
    confirmed: bool = False,
    text: str = "こんにちは",
) -> TextProcessorRequest:
    msg = ChatMessage(
        speech_id=speech_id,
        message_id=f"msg-{speech_id}",
        message_type="user",
        speaker_id="user",
        speaker_name="User",
        message=text,
    )
    return TextProcessorRequest(
        session_id=session_id,
        sequence_id=sequence_id,
        attempt_id=attempt_id,
        confirmed=confirmed,
        history=ChatHistory(messages=[msg]),
        request_message=msg,
    )


class _SpeculativeTestWorker(TextProcessorWorker):
    supports_speculative = True

    def __init__(self) -> None:
        super().__init__()
        self.events: list[str] = []
        self.fail_attempts: set[int] = set()
        self.hold_attempts: dict[int, asyncio.Event] = {}
        self.started_attempts: dict[int, asyncio.Event] = {}

    async def _commit_speculative(self, request: TextProcessorRequest) -> bool:
        self.events.append(f"commit:{request.attempt_id}")
        return True

    async def _discard_speculative(self, request: TextProcessorRequest) -> bool:
        self.events.append(f"discard:{request.attempt_id}")
        return True

    async def process_speculative_async(
        self,
        request: TextProcessorRequest,
        *,
        speculative_id: str,
        on_response_started: Callable[[], None],
    ) -> AsyncGenerator[TextProcessorResult]:
        self.events.append(f"spec:{request.attempt_id}:{speculative_id}")
        if request.attempt_id in self.fail_attempts:
            raise MastraResponseError("remote failure", reason="remote_error")
        on_response_started()
        if event := self.started_attempts.get(request.attempt_id):
            event.set()
        if hold := self.hold_attempts.get(request.attempt_id):
            await hold.wait()
        result = TextProcessorResult.from_request(
            request=request,
            message_type="system",
            speaker_id="ai",
            speaker_name="AI",
        )
        result.append_response_message(f"投機応答{request.attempt_id}")
        yield result
        result.finalize()
        yield result

    async def process_async(
        self, request: TextProcessorRequest
    ) -> AsyncGenerator[TextProcessorResult]:
        self.events.append(f"confirmed:{request.attempt_id}")
        result = TextProcessorResult.from_request(
            request=request,
            message_type="system",
            speaker_id="ai",
            speaker_name="AI",
        )
        result.append_response_message(f"確定応答{request.attempt_id}")
        yield result
        result.finalize()
        yield result


@pytest.mark.parametrize("confirmed", [True, False])
@pytest.mark.parametrize("text", ["", "　\t", "！？。", "\u200b", "🎵"])
def test_empty_recognition_is_rejected_before_generation(confirmed, text, caplog):
    async def run():
        worker = _SpeculativeTestWorker()
        ws = _FakeWebSocket([_request(confirmed=confirmed, text=text).to_msgpack()])
        with pytest.raises(ValueError, match="no meaningful text"):
            await worker.communicate(ws)
        assert worker.events == []
        assert ws.sent == []
        record = next(
            r.msg
            for r in caplog.records
            if isinstance(r.msg, dict)
            and r.msg.get("event") == "conversation_input_rejected"
        )
        assert record["reason"] == "empty_transcript"
        assert record["speech_id"] == 1
        assert "text" not in record

    asyncio.run(run())


def test_short_recognition_is_accepted():
    async def run():
        worker = _SpeculativeTestWorker()
        ws = _FakeWebSocket([_request(confirmed=True, text="うん").to_msgpack()])
        task = asyncio.create_task(worker.communicate(ws))
        await _wait_sent(ws, task, 2)
        ws.push(None)
        with pytest.raises(WebSocketDisconnect):
            await task
        assert worker.events == ["confirmed:1"]

    asyncio.run(run())


def test_speculative_failure_keeps_connection_and_falls_back() -> None:
    async def run() -> None:
        worker = _SpeculativeTestWorker()
        worker.fail_attempts.add(1)
        ws = _FakeWebSocket(
            [
                _request(attempt_id=1, sequence_id=1, confirmed=False).to_msgpack(),
                _request(attempt_id=2, sequence_id=2, confirmed=True).to_msgpack(),
            ]
        )
        task = asyncio.create_task(worker.communicate(ws))
        try:
            await _wait_sent(ws, task, 3)
            ws.push(None)
            with pytest.raises(WebSocketDisconnect):
                await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        # 1件目の投機失敗はspeculative_failedフレームで通知され、2件目の確定要求へ接続維持のまま継続する。
        notice = PipelineSpeculativeFailed.from_msgpack(ws.sent[0])
        assert notice.attempt_id == 1
        assert notice.reason == "remote_error"
        final = TextProcessorResult.from_msgpack(ws.sent[-1])
        assert final.attempt_id == 2
        assert final.end_of_response is True
        assert final.response_message.message == "確定応答2"

    asyncio.run(run())


def test_completed_speculative_discard_and_commit_serialize_before_next_request() -> (
    None
):
    async def run() -> None:
        worker = _SpeculativeTestWorker()
        ws = _FakeWebSocket([])
        task = asyncio.create_task(worker.communicate(ws))
        try:
            # 試行1を完了させたあとcancelを送り、試行2の確定要求を投入する。
            ws.push(
                _request(
                    speech_id=1, sequence_id=1, attempt_id=1, confirmed=False
                ).to_msgpack()
            )
            await _wait_sent(ws, task, 2)
            ws.push(
                PipelineCancelControl(
                    control="cancel",
                    session_id="sess-1",
                    speech_id=1,
                    attempt_id=1,
                    reason="superseded",
                ).to_msgpack()
            )
            ws.push(
                _request(
                    speech_id=1, sequence_id=2, attempt_id=2, confirmed=True
                ).to_msgpack()
            )
            await _wait_sent(ws, task, 4)

            # 試行3を完了させたあとcommitを送り、試行4の確定要求を投入する。
            ws.push(
                _request(
                    speech_id=2, sequence_id=3, attempt_id=3, confirmed=False
                ).to_msgpack()
            )
            await _wait_sent(ws, task, 6)
            ws.push(
                PipelineCommitControl(
                    control="commit",
                    session_id="sess-1",
                    speech_id=2,
                    attempt_id=3,
                ).to_msgpack()
            )
            ws.push(
                _request(
                    speech_id=3, sequence_id=4, attempt_id=4, confirmed=True
                ).to_msgpack()
            )
            await _wait_sent(ws, task, 8)
            ws.push(None)
            with pytest.raises(WebSocketDisconnect):
                await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        # discard:1 は confirmed:2 より前、commit:3 は confirmed:4 より前に完了していること。
        assert worker.events.index("discard:1") < worker.events.index("confirmed:2")
        assert worker.events.index("commit:3") < worker.events.index("confirmed:4")

    asyncio.run(run())


def test_in_flight_commit_waits_for_response_started_and_queued_commit_promotes() -> (
    None
):
    async def run() -> None:
        worker = _SpeculativeTestWorker()
        worker.hold_attempts[1] = asyncio.Event()
        worker.started_attempts[1] = asyncio.Event()
        ws = _FakeWebSocket([])
        task = asyncio.create_task(worker.communicate(ws))
        try:
            # 試行1を実行中ブロックし、その間に試行2（未開始投機）をキューへ入れてcommitで昇格させる。
            ws.push(
                _request(
                    speech_id=1, sequence_id=1, attempt_id=1, confirmed=False
                ).to_msgpack()
            )
            await asyncio.wait_for(worker.started_attempts[1].wait(), timeout=2.0)
            ws.push(
                _request(
                    speech_id=2, sequence_id=2, attempt_id=2, confirmed=False
                ).to_msgpack()
            )
            ws.push(
                PipelineCommitControl(
                    control="commit",
                    session_id="sess-1",
                    speech_id=1,
                    attempt_id=1,
                ).to_msgpack()
            )
            ws.push(
                PipelineCommitControl(
                    control="commit",
                    session_id="sess-1",
                    speech_id=2,
                    attempt_id=2,
                ).to_msgpack()
            )
            worker.hold_attempts[1].set()
            await _wait_sent(ws, task, 4)
            ws.push(None)
            with pytest.raises(WebSocketDisconnect):
                await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        assert "commit:1" in worker.events
        # 試行2はキュー待機中にcommitされたためspecではなくconfirmed（通常確定）として実行される。
        assert "confirmed:2" in worker.events
        assert not any(event.startswith("spec:2:") for event in worker.events)

    asyncio.run(run())


def test_commit_not_dropped_during_wait_pending_controls_or_task_startup() -> None:
    """wait_pending_controls()待機中とcreate_task直後の両窓でcommitが欠落しないことを検証する。"""

    class _BlockingControlWorker(_SpeculativeTestWorker):
        def __init__(self) -> None:
            super().__init__()
            self.discard_started = asyncio.Event()
            self.release_discard = asyncio.Event()

        async def _discard_speculative(self, request: TextProcessorRequest) -> bool:
            self.events.append(f"discard_start:{request.attempt_id}")
            self.discard_started.set()
            await self.release_discard.wait()
            self.events.append(f"discard_done:{request.attempt_id}")
            return True

    async def run() -> None:
        # 窓1: 先行試行1のdiscard HTTP完了待ち（wait_pending_controls）の間に試行2へcommitが届く。
        worker = _BlockingControlWorker()
        ws = _FakeWebSocket([])
        task = asyncio.create_task(worker.communicate(ws))
        try:
            ws.push(
                _request(
                    speech_id=1, sequence_id=1, attempt_id=1, confirmed=False
                ).to_msgpack()
            )
            await _wait_sent(ws, task, 2)
            ws.push(
                PipelineCancelControl(
                    control="cancel",
                    session_id="sess-1",
                    speech_id=1,
                    attempt_id=1,
                    reason="superseded",
                ).to_msgpack()
            )
            ws.push(
                _request(
                    speech_id=2, sequence_id=2, attempt_id=2, confirmed=False
                ).to_msgpack()
            )
            await asyncio.wait_for(worker.discard_started.wait(), timeout=2.0)
            # __process_requests が試行2をqueueから取り出して wait_pending_controls() で待つ間にcommitする。
            await asyncio.sleep(0.02)
            ws.push(
                PipelineCommitControl(
                    control="commit",
                    session_id="sess-1",
                    speech_id=2,
                    attempt_id=2,
                ).to_msgpack()
            )
            await asyncio.sleep(0.02)
            worker.release_discard.set()
            await _wait_sent(ws, task, 4)

            # 窓2: 試行3がcreate_task直後・子タスク実行開始前のターンでcommitを受信しても取りこぼさない。
            # __receive_requestsが試行3投入後に1回だけyieldすると、__process_requestsがcreate_task->await taskへ
            # 進んだ直後（子タスク本体実行前）にcommitが処理される。
            ws.push(
                _request(
                    speech_id=3, sequence_id=3, attempt_id=3, confirmed=False
                ).to_msgpack()
            )
            loop = asyncio.get_running_loop()
            loop.call_soon(
                ws.push,
                PipelineCommitControl(
                    control="commit",
                    session_id="sess-1",
                    speech_id=3,
                    attempt_id=3,
                ).to_msgpack(),
            )
            await _wait_sent(ws, task, 6)
            ws.push(
                _request(
                    speech_id=4, sequence_id=4, attempt_id=4, confirmed=True
                ).to_msgpack()
            )
            await _wait_sent(ws, task, 8)
            ws.push(None)
            with pytest.raises(WebSocketDisconnect):
                await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        assert "confirmed:2" in worker.events
        assert not any(event.startswith("spec:2:") for event in worker.events)
        assert "commit:3" in worker.events
        assert worker.events.index("commit:3") < worker.events.index("confirmed:4")

    asyncio.run(run())
