"""休止入り先行認識の接続調停・過負荷縮退・キャンセル回収・ログ診断を検証する。"""

import asyncio
import logging
import threading

import numpy as np
from sincro_config.websocket_diagnostics import WebSocketDiagnostics
from sincro_models import SpeechExtractorResult, SpeechRecognizerResult
from sincro_recognizer import recognition_connection
from sincro_recognizer.recognizer_execution import RecognizerExecution


class _FakeWebSocket:
    def __init__(self) -> None:
        self.incoming: asyncio.Queue[bytes | None] = asyncio.Queue()
        self.sent: list[SpeechRecognizerResult] = []

    async def receive_bytes(self) -> bytes:
        item = await self.incoming.get()
        if item is None:
            raise asyncio.CancelledError
        return item

    async def send_bytes(self, payload: bytes) -> None:
        self.sent.append(SpeechRecognizerResult.from_msgpack(payload))


class _PreconfirmTestWorker:
    def __init__(self) -> None:
        self.is_offloaded_to_cpu = False
        self.preconfirm_count = 0
        self.confirm_reused_count = 0
        self.preconfirm_started = threading.Event()
        self.preconfirm_release = threading.Event()
        self.preconfirm_release.set()

    def new_session(self) -> _PreconfirmTestSession:
        return _PreconfirmTestSession(self)


class _PreconfirmTestSession:
    def __init__(self, worker: _PreconfirmTestWorker) -> None:
        self.worker = worker
        self.preconfirmed_len = 0
        self.active_speech_id: int | None = None
        self.last_diag: dict[str, object] = {
            "confirmed_reuse": "none",
            "preconfirmed": False,
            "trimmed_samples": 0,
        }
        self.closed = False

    def needs_preconfirm(self, speech_id: int, sample_count: int) -> bool:
        return (
            not self.closed
            and self.active_speech_id == speech_id
            and sample_count > self.preconfirmed_len
        )

    def preconfirm(self, request: SpeechExtractorResult) -> bool:
        self.worker.preconfirm_started.set()
        assert self.worker.preconfirm_release.wait(3.0)
        self.worker.preconfirm_count += 1
        self.preconfirmed_len = int(request.voice.size)
        self.last_diag = {
            "confirmed_reuse": "none",
            "preconfirmed": True,
            "trimmed_samples": 0,
        }
        return True

    def recognize(
        self, request: SpeechExtractorResult
    ) -> tuple[SpeechRecognizerResult, dict[str, object] | None]:
        if request.confirmed:
            reused = self.preconfirmed_len > 0
            if reused:
                self.worker.confirm_reused_count += 1
            self.last_diag = {
                "confirmed_reuse": "reused" if reused else "none",
                "preconfirmed": reused,
                "trimmed_samples": 0,
            }
            self.preconfirmed_len = 0
            self.active_speech_id = None
            return (
                SpeechRecognizerResult(
                    session_id=request.session_id,
                    speech_id=request.speech_id,
                    sequence_id=request.sequence_id,
                    start_at=request.start_at,
                    confirmed=True,
                    result=[("確定", None)],
                ),
                None,
            )
        self.active_speech_id = request.speech_id
        self.last_diag = {
            "confirmed_reuse": "none",
            "preconfirmed": False,
            "trimmed_samples": 0,
        }
        return (
            SpeechRecognizerResult(
                session_id=request.session_id,
                speech_id=request.speech_id,
                sequence_id=request.sequence_id,
                start_at=request.start_at,
                confirmed=False,
                result=[("暫定", None)],
            ),
            None,
        )

    def consume_execution_diagnostics(self) -> dict[str, object]:
        diag = self.last_diag
        self.last_diag = {
            "confirmed_reuse": "none",
            "preconfirmed": False,
            "trimmed_samples": 0,
        }
        return diag

    def close(self) -> None:
        self.closed = True


def test_connection_triggers_preconfirm_on_idle_and_reuses_on_confirm(
    monkeypatch, caplog
) -> None:
    monkeypatch.setattr(recognition_connection, "PRE_CONFIRM_IDLE_DELAY_SECONDS", 0.03)
    caplog.set_level(logging.INFO, logger="sincro.RecognizerExecution")
    worker = _PreconfirmTestWorker()
    execution = RecognizerExecution(lambda: worker)

    async def run() -> None:
        ws = _FakeWebSocket()
        diag = WebSocketDiagnostics(logging.getLogger("test.conn"))
        task = asyncio.create_task(
            recognition_connection.recognize_connection(ws, execution, diag)
        )
        try:
            await ws.incoming.put(
                SpeechExtractorResult(
                    session_id="s1",
                    speech_id=1,
                    sequence_id=1,
                    start_at=1.0,
                    confirmed=False,
                    voice=np.full(1600, 1000, dtype=np.int16),
                ).to_msgpack()
            )
            async with asyncio.timeout(2.0):
                while len(ws.sent) < 1 or worker.preconfirm_count < 1:
                    await asyncio.sleep(0.005)
            await ws.incoming.put(
                SpeechExtractorResult(
                    session_id="s1",
                    speech_id=1,
                    sequence_id=2,
                    start_at=1.0,
                    confirmed=True,
                    voice=np.zeros(1600, dtype=np.int16),
                ).to_msgpack()
            )
            async with asyncio.timeout(2.0):
                while len(ws.sent) < 2:
                    await asyncio.sleep(0.005)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    try:
        asyncio.run(run())
    finally:
        execution.close()

    assert worker.preconfirm_count == 1
    assert worker.confirm_reused_count == 1
    rows = [r.msg for r in caplog.records if r.name == "sincro.RecognizerExecution"]
    lanes = [row["execution_lane"] for row in rows]
    assert lanes == ["primary", "primary_preconfirm", "primary"]
    assert rows[-1]["confirmed_reuse"] == "reused"
    assert rows[-1]["preconfirmed"] is True


def test_preconfirm_skips_when_offloaded_or_primary_busy() -> None:
    worker = _PreconfirmTestWorker()
    execution = RecognizerExecution(lambda: worker)

    async def run() -> None:
        session = execution.new_session()
        request = SpeechExtractorResult(
            session_id="s2",
            speech_id=1,
            sequence_id=1,
            start_at=1.0,
            confirmed=False,
            voice=np.full(1600, 1000, dtype=np.int16),
        )
        await execution.recognize(session, request)

        # CPU 退避中は先行認識をスキップして通常確定へ縮退する。
        worker.is_offloaded_to_cpu = True
        assert execution.can_schedule_preconfirm() is False
        assert await execution.preconfirm(session, request) is False
        assert worker.preconfirm_count == 0
        worker.is_offloaded_to_cpu = False

        # 主実行スレッドビジー中（別推論実行中）は競合せず先行認識をスキップする。
        worker.preconfirm_release.clear()
        first = asyncio.create_task(execution.preconfirm(session, request))
        async with asyncio.timeout(2.0):
            while not worker.preconfirm_started.is_set():
                await asyncio.sleep(0.005)
        assert execution.can_schedule_preconfirm() is False
        assert await execution.preconfirm(session, request) is False
        worker.preconfirm_release.set()
        assert await first is True

    try:
        asyncio.run(run())
    finally:
        execution.close()


def test_connection_cancels_preconfirm_on_resumed_speech_and_disconnect(
    monkeypatch,
) -> None:
    monkeypatch.setattr(recognition_connection, "PRE_CONFIRM_IDLE_DELAY_SECONDS", 0.02)
    worker = _PreconfirmTestWorker()
    execution = RecognizerExecution(lambda: worker)

    async def run() -> None:
        ws = _FakeWebSocket()
        diag = WebSocketDiagnostics(logging.getLogger("test.conn.cancel"))
        before = set(asyncio.all_tasks())
        task = asyncio.create_task(
            recognition_connection.recognize_connection(ws, execution, diag)
        )
        try:
            worker.preconfirm_release.clear()
            await ws.incoming.put(
                SpeechExtractorResult(
                    session_id="s3",
                    speech_id=1,
                    sequence_id=1,
                    start_at=1.0,
                    confirmed=False,
                    voice=np.full(1600, 1000, dtype=np.int16),
                ).to_msgpack()
            )
            # 休止入り先行認識が開始されるのを待つ。
            async with asyncio.timeout(2.0):
                while not worker.preconfirm_started.is_set():
                    await asyncio.sleep(0.005)
            # 発話再開（confirmed=False）を投入し、先行認識を回収して次要求を処理させる。
            await ws.incoming.put(
                SpeechExtractorResult(
                    session_id="s3",
                    speech_id=1,
                    sequence_id=2,
                    start_at=1.0,
                    confirmed=False,
                    voice=np.full(1600, 1500, dtype=np.int16),
                ).to_msgpack()
            )
            worker.preconfirm_release.set()
            async with asyncio.timeout(2.0):
                while len(ws.sent) < 2:
                    await asyncio.sleep(0.005)
        finally:
            worker.preconfirm_release.set()
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await asyncio.sleep(0)
        assert (set(asyncio.all_tasks()) - before) == set()

    try:
        asyncio.run(run())
    finally:
        execution.close()


def test_cancel_preconfirm_survives_repeated_cancellation_and_closes_session(
    monkeypatch,
) -> None:
    """開始済み先行推論の回収中に重複キャンセルが届いても完了回収と session.close() を完遂する。"""
    monkeypatch.setattr(recognition_connection, "PRE_CONFIRM_IDLE_DELAY_SECONDS", 0.02)
    worker = _PreconfirmTestWorker()
    created_sessions: list[_PreconfirmTestSession] = []
    orig_new_session = worker.new_session

    def _capture_session() -> _PreconfirmTestSession:
        session = orig_new_session()
        created_sessions.append(session)
        return session

    worker.new_session = _capture_session  # type: ignore[method-assign]  # reason: 接続終了時の session.close() 完了を検証する。
    execution = RecognizerExecution(lambda: worker)

    async def run() -> None:
        ws = _FakeWebSocket()
        diag = WebSocketDiagnostics(logging.getLogger("test.conn.dup_cancel"))
        before = set(asyncio.all_tasks())
        task = asyncio.create_task(
            recognition_connection.recognize_connection(ws, execution, diag)
        )
        try:
            worker.preconfirm_release.clear()
            await ws.incoming.put(
                SpeechExtractorResult(
                    session_id="s4",
                    speech_id=1,
                    sequence_id=1,
                    start_at=1.0,
                    confirmed=False,
                    voice=np.full(1600, 1000, dtype=np.int16),
                ).to_msgpack()
            )
            async with asyncio.timeout(2.0):
                while not worker.preconfirm_started.is_set():
                    await asyncio.sleep(0.005)
            # 開始済み先行推論がブロックしている間に重複キャンセルを複数回送る。
            task.cancel()
            await asyncio.sleep(0.01)
            task.cancel()
            await asyncio.sleep(0.01)
            assert not task.done()
            worker.preconfirm_release.set()
            await asyncio.gather(task, return_exceptions=True)
        finally:
            worker.preconfirm_release.set()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        await asyncio.sleep(0)
        assert created_sessions
        assert created_sessions[0].closed is True
        assert (set(asyncio.all_tasks()) - before) == set()

    try:
        asyncio.run(run())
    finally:
        execution.close()
