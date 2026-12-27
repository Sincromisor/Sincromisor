"""speech-translator のアイドル時 CPU 退避設定・排他タイマー・LIVoice 退避復帰を検証する。"""

import asyncio
import logging
import sys
import threading
import time
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sincro_models import SpeechTranslatorEvent, SpeechTranslatorInitializeRequest
from speech_translator.app import create_app
from speech_translator.engine import EngineOutput, TranslationEngine, TranslationSession
from speech_translator.fake_engine import FakeEngine
from speech_translator.livoice_engine import LIVoiceEngine
from speech_translator.livoice_offload import (
    clear_cuda_graph_caches,
    move_speech_decoder,
)
from speech_translator.models.process_argument import SpeechTranslatorProcessArgument
from speech_translator.worker import TranslatorBusyError, TranslatorWorker

PATH = "/api/v1/SpeechTranslator/translate"
STATUS = "/api/v1/SpeechTranslator/statuses"
REQUEST = SpeechTranslatorInitializeRequest(session_id="idle-test", direction="ja2en")


def _parse_args(
    monkeypatch: pytest.MonkeyPatch, argv: list[str] | None = None
) -> SpeechTranslatorProcessArgument:
    monkeypatch.setattr("sys.argv", argv or ["translator"])
    return SpeechTranslatorProcessArgument.argparse()


@pytest.mark.parametrize("raw_value", ["0", "5", "300"])
def test_idle_offload_seconds_valid(
    monkeypatch: pytest.MonkeyPatch, raw_value: str
) -> None:
    monkeypatch.setenv("SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS", raw_value)
    args = _parse_args(monkeypatch)
    assert args.idle_offload_seconds == int(raw_value)


@pytest.mark.parametrize("raw_value", ["", "-1", "abc", "1.5", "true", "false"])
def test_idle_offload_seconds_invalid_rejected(
    monkeypatch: pytest.MonkeyPatch, raw_value: str
) -> None:
    monkeypatch.setenv("SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS", raw_value)
    with pytest.raises(ValidationError):
        _parse_args(monkeypatch)


def test_idle_offload_seconds_default_and_cli_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS", raising=False)
    assert _parse_args(monkeypatch).idle_offload_seconds == 300
    monkeypatch.setenv("SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS", "300")
    args = _parse_args(monkeypatch, ["translator", "--idle-offload-seconds", "0"])
    assert args.idle_offload_seconds == 0


def test_fake_engine_idle_offload_does_not_import_torch() -> None:
    was_loaded = "torch" in sys.modules
    engine = FakeEngine()
    assert engine.offload_to_cpu() is False
    assert engine.ensure_ready() is False
    if not was_loaded:
        assert "torch" not in sys.modules


class _StubSession(TranslationSession):
    def __init__(self, events: list[str]) -> None:
        self._events = events

    def step(self, pcm: bytes) -> EngineOutput:
        return EngineOutput(" ok", b"\x00\x00")

    def finish(self) -> EngineOutput:
        return EngineOutput(" ok")

    def close(self) -> None:
        self._events.append("close")


class _StubOffloadEngine(TranslationEngine):
    def __init__(
        self,
        *,
        offload_started: Event | None = None,
        offload_release: Event | None = None,
    ) -> None:
        self.offloaded = False
        self.events: list[str] = []
        self.threads: list[int] = []
        self.offload_done = Event()
        self._offload_started = offload_started
        self._offload_release = offload_release

    def offload_to_cpu(self) -> bool:
        self.threads.append(threading.get_ident())
        if self._offload_started is not None:
            self._offload_started.set()
        if self._offload_release is not None:
            self._offload_release.wait(timeout=5.0)
        if self.offloaded:
            return False
        self.offloaded = True
        self.events.append("offload")
        self.offload_done.set()
        return True

    def ensure_ready(self) -> bool:
        self.threads.append(threading.get_ident())
        if not self.offloaded:
            return False
        self.offloaded = False
        self.events.append("restore")
        return True

    def open(self, request: SpeechTranslatorInitializeRequest) -> TranslationSession:
        self.ensure_ready()
        assert self.offloaded is False
        self.events.append("open")
        return _StubSession(self.events)


def test_app_idle_offloads_keeps_statuses_200_and_restores_on_session() -> None:
    engine = _StubOffloadEngine()
    with TestClient(
        create_app(engine, engine_name="livoice", idle_offload_seconds=0.05)
    ) as client:
        # 起動後の無通信経過で自動退避されること
        assert engine.offload_done.wait(2.0)
        assert engine.offloaded is True

        # 退避中も /statuses は HTTP 200 & ready=True を維持する
        resp = client.get(STATUS)
        assert resp.status_code == 200
        assert resp.json() == {
            "worker_type": "SpeechTranslator",
            "ready": True,
            "engine": "livoice",
            "busy": False,
        }

        # 新規セッション開始時に自動復帰し、セッション終了後に再び退避されること
        engine.offload_done.clear()
        with client.websocket_connect(PATH) as ws:
            ws.send_bytes(REQUEST.to_msgpack())
            ready = SpeechTranslatorEvent.from_msgpack(ws.receive_bytes())
            assert ready.event_type == "ready"
            assert engine.offloaded is False
            ws.send_text('{"type":"finish"}')
            text_ev = SpeechTranslatorEvent.from_msgpack(ws.receive_bytes())
            assert text_ev.event_type == "text"
            done = SpeechTranslatorEvent.from_msgpack(ws.receive_bytes())
            assert done.event_type == "done"

        assert engine.offload_done.wait(2.0)
        assert engine.offloaded is True
        assert engine.events == ["offload", "restore", "open", "close", "offload"]
        # 退避・復帰はすべて同じ単一推論スレッド上で実行される
        assert len(set(engine.threads)) == 1


def test_zero_idle_offload_seconds_never_triggers_offload() -> None:
    engine = _StubOffloadEngine()
    with TestClient(
        create_app(engine, engine_name="livoice", idle_offload_seconds=0)
    ) as client:
        time.sleep(0.12)
        assert engine.offloaded is False
        assert engine.events == []
        assert client.get(STATUS).status_code == 200


def test_session_during_in_progress_offload_respects_lock_and_aclose_waits() -> None:
    started = Event()
    release = Event()
    engine = _StubOffloadEngine(offload_started=started, offload_release=release)

    async def run() -> None:
        worker = TranslatorWorker(engine, busy_timeout=0.05, idle_offload_seconds=0.02)
        worker.start()
        assert await asyncio.to_thread(started.wait, 2.0)
        assert worker.busy is True

        # 退避実行中の新規接続は busy_timeout で安全に弾かれる
        with pytest.raises(TranslatorBusyError):
            async with worker.session(REQUEST):
                pass

        # 退避実行中の aclose() は完了を待ってから終了する
        close_task = asyncio.create_task(worker.aclose())
        await asyncio.sleep(0.05)
        assert not close_task.done()
        release.set()
        await close_task
        assert engine.offloaded is True

    asyncio.run(run())


class _FakeMovable:
    def __init__(self, *, fail_device: str | None = None) -> None:
        self.device = "cuda:0"
        self.fail_device = fail_device
        self.moves: list[str] = []

    def to(self, device: str) -> _FakeMovable:
        self.moves.append(device)
        if self.fail_device == device:
            raise RuntimeError(f"move to {device} failed")
        self.device = device
        return self


def _make_stub_livoice_engine(
    *,
    model_fail: str | None = None,
    flow_fail: str | None = None,
    hift_fail: str | None = None,
) -> tuple[LIVoiceEngine, _FakeMovable, _FakeMovable, _FakeMovable, Mock]:
    engine = LIVoiceEngine.__new__(LIVoiceEngine)
    model = _FakeMovable(fail_device=model_fail)
    flow = _FakeMovable(fail_device=flow_fail)
    hift = _FakeMovable(fail_device=hift_fail)
    talker = SimpleNamespace(
        _decode_graphs={"k": "graph"}, _trial_second_graph="graph2"
    )
    model.talker = talker  # type: ignore[attr-defined]
    model.__dict__["_thinker_static_ring"] = "ring0"
    model.__dict__["_thinker_static_ring_1"] = "ring1"
    model.speech_decoder = (flow, hift)  # type: ignore[attr-defined]

    cuda_mock = SimpleNamespace(
        synchronize=Mock(),
        empty_cache=Mock(),
    )
    engine._torch = SimpleNamespace(cuda=cuda_mock)  # noqa: SLF001  # reason: モデル不要単体テスト用スタブ注入。
    engine._device = "cuda:0"  # noqa: SLF001  # reason: モデル不要単体テスト用スタブ注入。
    engine._quantization = "thinker-int4"  # noqa: SLF001  # reason: モデル不要単体テスト用スタブ注入。
    engine._model = model  # noqa: SLF001  # reason: モデル不要単体テスト用スタブ注入。
    engine._device_state = "cuda"  # noqa: SLF001  # reason: モデル不要単体テスト用スタブ注入。
    return engine, model, flow, hift, cuda_mock.empty_cache


def test_livoice_offload_clears_cuda_graphs_moves_decoder_and_logs(
    caplog: pytest.LogCaptureFixture,
) -> None:
    engine, model, flow, hift, empty_cache = _make_stub_livoice_engine()
    with caplog.at_level(logging.INFO, logger="sincro.SpeechTranslator"):
        assert engine.offload_to_cpu() is True
        assert engine.offload_to_cpu() is False
        assert engine.is_offloaded_to_cpu is True
        assert model.device == "cpu"
        assert flow.device == "cpu"
        assert hift.device == "cpu"
        assert not hasattr(model, "_thinker_static_ring")
        assert not hasattr(model, "_thinker_static_ring_1")
        assert not hasattr(model.talker, "_decode_graphs")  # type: ignore[attr-defined]
        assert not hasattr(model.talker, "_trial_second_graph")  # type: ignore[attr-defined]
        assert empty_cache.call_count == 1

        assert engine.ensure_ready() is True
        assert engine.ensure_ready() is False
        assert engine.is_offloaded_to_cpu is False
        assert model.device == "cuda:0"
        assert flow.device == "cuda:0"
        assert hift.device == "cuda:0"

    events = [
        record.msg
        for record in caplog.records
        if isinstance(record.msg, dict)
        and record.msg.get("event") == "translator_model_offload"
    ]
    assert [e["action"] for e in events] == ["offload_to_cpu", "restore_to_cuda"]
    for entry in events:
        assert entry["outcome"] == "success"
        assert entry["quantization"] == "thinker-int4"
        assert "text" not in entry
        assert "voice" not in entry


def test_livoice_partial_offload_failure_heals_on_next_offload_and_restore() -> None:
    engine, model, flow, hift, empty_cache = _make_stub_livoice_engine(flow_fail="cpu")
    with pytest.raises(RuntimeError, match="move to cpu failed"):
        engine.offload_to_cpu()
    # 途中失敗時は partial 状態になり、後続の再退避でも残存VRAMを回収できる
    assert engine.is_offloaded_to_cpu is False
    assert model.device == "cpu"
    assert flow.device == "cuda:0"
    assert empty_cache.call_count == 1

    flow.fail_device = None
    assert engine.offload_to_cpu() is True
    assert engine.is_offloaded_to_cpu is True
    assert flow.device == "cpu"
    assert hift.device == "cpu"

    assert engine.ensure_ready() is True
    assert engine.is_offloaded_to_cpu is False
    assert model.device == "cuda:0"
    assert flow.device == "cuda:0"
    assert hift.device == "cuda:0"


def test_livoice_restore_failure_rolls_back_all_parts_to_cpu() -> None:
    engine, model, flow, hift, empty_cache = _make_stub_livoice_engine()
    assert engine.offload_to_cpu() is True
    empty_cache.reset_mock()

    hift.fail_device = "cuda:0"
    with pytest.raises(RuntimeError, match="move to cuda:0 failed"):
        engine.ensure_ready()
    # hift 復帰失敗時は model と flow も CPU へロールバックされる
    assert engine.is_offloaded_to_cpu is True
    assert model.device == "cpu"
    assert flow.device == "cpu"
    assert hift.device == "cpu"
    assert empty_cache.call_count == 1


def test_worker_offload_exception_is_logged_and_aclose_waits_for_active_session() -> (
    None
):
    offload_called = Event()
    session_open_started = Event()
    session_open_release = Event()

    class _FailingOffloadEngine(TranslationEngine):
        def __init__(self) -> None:
            self.closed = 0

        def offload_to_cpu(self) -> bool:
            offload_called.set()
            raise RuntimeError("secret-host-oom")

        def open(
            self, request: SpeechTranslatorInitializeRequest
        ) -> TranslationSession:
            session_open_started.set()
            session_open_release.wait(timeout=5.0)
            events: list[str] = []
            return _StubSession(events)

    async def run() -> None:
        engine = _FailingOffloadEngine()
        worker = TranslatorWorker(engine, busy_timeout=0.5, idle_offload_seconds=0.02)
        worker.start()
        # 退避例外が発生してもタスク・ロックが壊れないこと
        assert await asyncio.to_thread(offload_called.wait, 2.0)
        await asyncio.sleep(0.05)
        assert worker.busy is False

        # アクティブセッション中に aclose() を呼んでも、セッション解放を待ってから executor を閉じる
        async def run_session() -> None:
            async with worker.session(REQUEST):
                pass

        sess_task = asyncio.create_task(run_session())
        assert await asyncio.to_thread(session_open_started.wait, 2.0)
        close_task = asyncio.create_task(worker.aclose())
        await asyncio.sleep(0.05)
        assert not close_task.done()
        session_open_release.set()
        await sess_task
        await close_task

    asyncio.run(run())


def test_active_session_cancels_and_suppresses_idle_offload() -> None:
    engine = _StubOffloadEngine()

    async def run() -> None:
        worker = TranslatorWorker(engine, busy_timeout=1.0, idle_offload_seconds=0.08)
        worker.start()
        try:
            # タイマー発火前(0.04s)にセッション開始すれば退避されない
            await asyncio.sleep(0.04)
            async with worker.session(REQUEST):
                # セッション中はタイムアウト(0.08s)を超えても退避されない
                await asyncio.sleep(0.15)
                assert engine.offloaded is False
                assert engine.events == ["open"]
            # セッション終了後に初めて退避される
            assert await asyncio.to_thread(engine.offload_done.wait, 2.0)
            assert engine.offloaded is True
        finally:
            await worker.aclose()

    asyncio.run(run())


def test_helper_functions_handle_missing_optional_attrs() -> None:
    plain = SimpleNamespace()
    assert clear_cuda_graph_caches(plain) == []
    move_speech_decoder(plain, "cpu")


def test_http_prewarm_and_offload_endpoints_manage_state_and_respect_busy() -> None:
    engine = _StubOffloadEngine()
    app = create_app(engine, engine_name="fake", idle_offload_seconds=60.0)
    with TestClient(app) as client:
        # 非稼働時は即時退避を受理する
        resp_offload = client.post("/api/v1/SpeechTranslator/offload")
        assert resp_offload.status_code == 200
        assert resp_offload.json() == {
            "worker_type": "SpeechTranslator",
            "action": "offload",
            "status": "accepted",
        }
        assert engine.offload_done.wait(2.0)
        assert engine.offloaded is True

        # 退避中にprewarmを受け付けると復帰する
        resp_prewarm = client.post("/api/v1/SpeechTranslator/prewarm")
        assert resp_prewarm.status_code == 200
        assert resp_prewarm.json() == {
            "worker_type": "SpeechTranslator",
            "action": "prewarm",
            "status": "accepted",
        }
        deadline = time.perf_counter() + 2.0
        while engine.offloaded and time.perf_counter() < deadline:
            time.sleep(0.01)
        assert engine.offloaded is False

        # WebSocket翻訳セッション稼働中はoffload・prewarmともbusyを返し中断しない
        with client.websocket_connect(PATH) as ws:
            ws.send_bytes(REQUEST.to_msgpack())
            ready = SpeechTranslatorEvent.from_msgpack(ws.receive_bytes())
            assert ready.event_type == "ready"
            assert client.post("/api/v1/SpeechTranslator/offload").json() == {
                "worker_type": "SpeechTranslator",
                "action": "offload",
                "status": "busy",
            }
            assert client.post("/api/v1/SpeechTranslator/prewarm").json() == {
                "worker_type": "SpeechTranslator",
                "action": "prewarm",
                "status": "busy",
            }
            assert engine.offloaded is False


def test_http_offload_returns_noop_when_idle_offload_disabled_and_prewarm_rearms_idle() -> (
    None
):
    engine_disabled = _StubOffloadEngine()
    app_disabled = create_app(
        engine_disabled, engine_name="fake", idle_offload_seconds=0
    )
    with TestClient(app_disabled) as client:
        assert client.post("/api/v1/SpeechTranslator/offload").json() == {
            "worker_type": "SpeechTranslator",
            "action": "offload",
            "status": "noop",
        }
        assert engine_disabled.offloaded is False

    # prewarm完了後に無通信が続けば再びアイドル退避されること
    engine_rearm = _StubOffloadEngine()
    app_rearm = create_app(engine_rearm, engine_name="fake", idle_offload_seconds=0.08)
    with TestClient(app_rearm) as client:
        assert engine_rearm.offload_done.wait(2.0)
        assert engine_rearm.offloaded is True

        engine_rearm.offload_done.clear()
        assert (
            client.post("/api/v1/SpeechTranslator/prewarm").json()["status"]
            == "accepted"
        )
        assert engine_rearm.offload_done.wait(2.0)
        assert engine_rearm.offloaded is True
        assert "restore" in engine_rearm.events


def test_session_waits_for_slow_prewarm_beyond_busy_timeout() -> None:
    prewarm_started = Event()
    prewarm_release = Event()

    class _SlowPrewarmEngine(_StubOffloadEngine):
        def ensure_ready(self) -> bool:
            if not self.offloaded:
                return False
            prewarm_started.set()
            prewarm_release.wait(timeout=5.0)
            return super().ensure_ready()

    async def run() -> None:
        engine = _SlowPrewarmEngine()
        engine.offloaded = True
        worker = TranslatorWorker(engine, busy_timeout=0.05, idle_offload_seconds=60.0)
        worker.start()
        try:
            assert worker.schedule_prewarm() == "accepted"
            assert await asyncio.to_thread(prewarm_started.wait, 2.0)

            async def open_and_close() -> None:
                async with worker.session(REQUEST):
                    assert engine.offloaded is False

            # 先読み復帰が busy_timeout(0.05s) を超えても、利用者セッションを translator_busy にしない
            session_task = asyncio.create_task(open_and_close())
            await asyncio.sleep(0.12)
            assert not session_task.done()
            prewarm_release.set()
            await session_task
        finally:
            await worker.aclose()

    asyncio.run(run())


def test_worker_open_failure_after_restore_rolls_back_to_cpu(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine, model, flow, hift, _ = _make_stub_livoice_engine()
    assert engine.offload_to_cpu()
    monkeypatch.setattr(engine, "_gate_class", lambda _: object(), raising=False)
    monkeypatch.setattr(engine, "_detector", object(), raising=False)
    monkeypatch.setattr(
        engine, "_make_session", Mock(side_effect=RuntimeError("simulated CUDA OOM"))
    )

    async def run() -> None:
        worker = TranslatorWorker(engine, idle_offload_seconds=0)
        try:
            with pytest.raises(RuntimeError, match="simulated CUDA OOM"):
                async with worker.session(REQUEST):
                    pytest.fail("failed session was opened")
            assert engine.is_offloaded_to_cpu
            assert model.device == flow.device == hift.device == "cpu"
        finally:
            await worker.aclose()

    asyncio.run(run())


@pytest.mark.parametrize("cancelled", [True, False])
def test_departing_waiter_rearms_idle_timer(
    monkeypatch: pytest.MonkeyPatch, cancelled: bool
) -> None:
    # 先行セッションの解放直後に待機側へタイムアウトや取消が配送される順序を固定する。
    async def run() -> None:
        engine = _StubOffloadEngine()
        worker = TranslatorWorker(engine, idle_offload_seconds=0.02)
        waiting = asyncio.Event()
        released = asyncio.Event()
        original_wait_for = asyncio.wait_for

        async def wait_for(awaitable, timeout):
            if not waiting.is_set():
                waiting.set()
                return await original_wait_for(awaitable, timeout)
            # 先行処理がロックを返すまで待つが、この待機者は取得しない。
            awaitable.close()
            await released.wait()
            raise TimeoutError

        monkeypatch.setattr(asyncio, "wait_for", wait_for)
        try:
            async with worker.session(REQUEST):

                async def wait_session():
                    async with worker.session(REQUEST):
                        pytest.fail("departing waiter acquired lock")

                task = asyncio.create_task(wait_session())
                # 後続が待機者として登録された後に先行セッションを終了する。
                await asyncio.sleep(0)
            if cancelled:
                task.cancel()
            else:
                released.set()
            expected = asyncio.CancelledError if cancelled else TranslatorBusyError
            with pytest.raises(expected):
                await task
            assert await asyncio.to_thread(engine.offload_done.wait, 2.0)
        finally:
            await worker.aclose()

    asyncio.run(run())
