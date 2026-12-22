"""固定通信契約と疑似エンジンによるWebSocketセッションを検証する。"""

import logging
from threading import Event

import msgpack
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sincro_models import (
    SpeechTranslatorControlRequest,
    SpeechTranslatorEvent,
    SpeechTranslatorInitializeRequest,
)
from speech_translator.app import create_app
from speech_translator.engine import EngineOutput, TranslationEngine, TranslationSession
from speech_translator.fake_engine import FakeEngine
from speech_translator.stream import InputBuffer
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

PATH = "/api/v1/SpeechTranslator/translate"
STATUS = "/api/v1/SpeechTranslator/statuses"
REQUEST = SpeechTranslatorInitializeRequest(
    session_id="test-session", direction="ja2en"
)


def receive(ws: WebSocketTestSession) -> SpeechTranslatorEvent:
    return SpeechTranslatorEvent.from_msgpack(ws.receive_bytes())


def initialize(ws: WebSocketTestSession) -> None:
    ws.send_bytes(REQUEST.to_msgpack())
    assert receive(ws).event_type == "ready"


def test_translation_and_finish() -> None:
    with TestClient(create_app(FakeEngine())) as client:
        assert client.get(STATUS).json()["ready"]
        with client.websocket_connect(PATH) as ws:
            initialize(ws)
            ws.send_bytes(bytes(640))
            ws.send_bytes(bytes(3200))
            ws.send_text('{"type":"finish"}')
            ws.send_text('{"type":"finish"}')
            ws.send_bytes(bytes(3200))
            events = [receive(ws) for _ in range(5)]
            assert [event.event_type for event in events] == [
                "text",
                "audio",
                "text",
                "audio",
                "done",
            ]
            assert [event.sequence for event in events] == list(range(2, 7))
            assert events[0].text == events[2].text == " translated"
            assert len(events[1].audio_pcm or b"") == 4800
            assert len(events[3].audio_pcm or b"") == 960
            with pytest.raises(WebSocketDisconnect) as error:
                ws.receive_bytes()
            assert error.value.code == 1000


@pytest.mark.parametrize(
    ("size", "rate"),
    [(31998, 16000), (32001, 16000), (320002, 16000), (32000, 24000), (0, 16000)],
)
def test_bad_sample(size: int, rate: int) -> None:
    data = REQUEST.model_dump()
    data.update(voice_sample=bytes(size), voice_sample_sampling_rate=rate)
    with (
        TestClient(create_app(FakeEngine())) as client,
        client.websocket_connect(PATH) as ws,
    ):
        ws.send_bytes(msgpack.packb(data))
        assert receive(ws).error_code == "invalid_request"


@pytest.mark.parametrize("pcm", [b"", b"x", bytes(65538)])
def test_invalid_pcm(pcm: bytes) -> None:
    with (
        TestClient(create_app(FakeEngine())) as client,
        client.websocket_connect(PATH) as ws,
    ):
        initialize(ws)
        ws.send_bytes(pcm)
        assert receive(ws).error_code == "protocol_error"


@pytest.mark.parametrize(
    ("control", "code"),
    [
        ('{"type":"bad"}', "invalid_request"),
        ('{"type":"finish","extra":true}', "invalid_request"),
        ("{", "invalid_request"),
        ("x" * 1025, "protocol_error"),
    ],
)
def test_invalid_control(control: str, code: str) -> None:
    with (
        TestClient(create_app(FakeEngine())) as client,
        client.websocket_connect(PATH) as ws,
    ):
        initialize(ws)
        ws.send_text(control)
        assert receive(ws).error_code == code


class TrackingSession(TranslationSession):
    """セッション解放を数え、必要時に推論例外を発生させる。"""

    def __init__(self, fail: bool = False) -> None:
        self.closed = 0
        self.fail = fail
        self.closed_event = Event()

    def step(self, pcm: bytes) -> EngineOutput:
        if self.fail:
            raise RuntimeError("secret translation and sample")
        return EngineOutput("secret translation", b"\x00\x00")

    def finish(self) -> EngineOutput:
        return EngineOutput("secret translation")

    def close(self) -> None:
        self.closed += 1
        self.closed_event.set()


class TrackingEngine(TranslationEngine):
    """接続ごとに解放を観測できる推論セッションを作る。"""

    def __init__(self, fail: bool = False) -> None:
        self.sessions: list[TrackingSession] = []
        self.fail = fail

    def open(self, request: SpeechTranslatorInitializeRequest) -> TranslationSession:
        session = TrackingSession(self.fail)
        self.sessions.append(session)
        return session


def test_busy_disconnect_reconnect() -> None:
    engine = TrackingEngine()
    with TestClient(create_app(engine, busy_timeout=0.05)) as client:
        with client.websocket_connect(PATH) as first:
            initialize(first)
            assert client.get(STATUS).json()["busy"]
            with client.websocket_connect(PATH) as second:
                second.send_bytes(REQUEST.to_msgpack())
                assert receive(second).error_code == "translator_busy"
                with pytest.raises(WebSocketDisconnect) as error:
                    second.receive_bytes()
                assert error.value.code == 1013
        assert engine.sessions[0].closed_event.wait(1)
        with client.websocket_connect(PATH) as third:
            initialize(third)
        assert engine.sessions[1].closed_event.wait(1)
    assert [session.closed for session in engine.sessions] == [1, 1]


def test_engine_error_is_redacted(caplog: pytest.LogCaptureFixture) -> None:
    engine = TrackingEngine(fail=True)
    with (
        caplog.at_level(logging.INFO),
        TestClient(create_app(engine)) as client,
        client.websocket_connect(PATH) as ws,
    ):
        initialize(ws)
        ws.send_bytes(bytes(3200))
        assert receive(ws).error_code == "engine_error"
    assert engine.sessions[0].closed == 1
    assert "secret translation" not in caplog.text


def test_late_hysteresis() -> None:
    buffer = InputBuffer()
    for size, expected in [
        (160000, None),
        (160002, True),
        (160004, None),
        (64000, None),
        (63998, False),
        (0, None),
    ]:
        buffer.pending_bytes = size
        assert buffer.update_late() is expected


def test_model_roundtrip() -> None:
    for sample in (None, bytes(32000), bytes(320000)):
        request = SpeechTranslatorInitializeRequest(
            session_id="test",
            direction="en2ja",
            voice_sample=sample,
            voice_sample_sampling_rate=16000 if sample else None,
        )
        assert (
            SpeechTranslatorInitializeRequest.from_msgpack(request.to_msgpack())
            == request
        )
    events = [
        SpeechTranslatorEvent(event_type="ready", sequence=1),
        SpeechTranslatorEvent(event_type="text", sequence=2, text=" hello"),
        SpeechTranslatorEvent(
            event_type="audio",
            sequence=3,
            audio_pcm=b"\x00\x00",
            audio_sampling_rate=24000,
        ),
        SpeechTranslatorEvent(event_type="late", sequence=4, late=False),
        SpeechTranslatorEvent(event_type="done", sequence=5),
        SpeechTranslatorEvent(
            event_type="error", sequence=6, error_code="engine_error"
        ),
    ]
    for event in events:
        assert SpeechTranslatorEvent.from_msgpack(event.to_msgpack()) == event
    control = SpeechTranslatorControlRequest(type="finish")
    assert (
        SpeechTranslatorControlRequest.model_validate_json(control.model_dump_json())
        == control
    )


def test_strict_wire_validation() -> None:
    data = REQUEST.model_dump()
    del data["voice_sample"]
    with pytest.raises(ValueError, match="Missing MessagePack fields"):
        SpeechTranslatorInitializeRequest.from_msgpack(msgpack.packb(data))
    data = REQUEST.model_dump()
    data["input_channels"] = True
    with pytest.raises(ValidationError):
        SpeechTranslatorInitializeRequest.from_msgpack(msgpack.packb(data))
    with pytest.raises(ValidationError):
        SpeechTranslatorEvent(event_type="ready", sequence=1, late=False)


class BlockingSession(TrackingSession):
    """推論中の受信と後片付けの排他状態を制御できるセッション。"""

    def __init__(self) -> None:
        super().__init__()
        self.entered = Event()
        self.release_step = Event()

    def step(self, pcm: bytes) -> EngineOutput:
        self.entered.set()
        if not self.release_step.wait(5):
            raise RuntimeError("Test inference timeout")
        return super().step(pcm)


class BlockingEngine(TranslationEngine):
    def __init__(self) -> None:
        self.session = BlockingSession()

    def open(self, request: SpeechTranslatorInitializeRequest) -> TranslationSession:
        return self.session


def test_late_websocket() -> None:
    engine = BlockingEngine()
    with TestClient(create_app(engine)) as client, client.websocket_connect(PATH) as ws:
        initialize(ws)
        try:
            ws.send_bytes(bytes(64000))
            assert engine.session.entered.wait(2)
            ws.send_bytes(bytes(64000))
            ws.send_bytes(bytes(32002))
            event = receive(ws)
            assert event.event_type == "late"
            assert event.late is True
            ws.send_text('{"type":"finish"}')
        finally:
            engine.session.release_step.set()
        transitions = [event.late]
        for _ in range(160):
            event = receive(ws)
            if event.event_type == "late":
                transitions.append(event.late)
            if event.event_type == "done":
                break
        assert event.event_type == "done"
        assert transitions == [True, False]
    assert engine.session.closed == 1


def test_disconnect_during_inference() -> None:
    engine = BlockingEngine()
    with TestClient(create_app(engine, busy_timeout=0.05)) as client:
        try:
            with client.websocket_connect(PATH) as ws:
                initialize(ws)
                ws.send_bytes(bytes(3200))
                assert engine.session.entered.wait(2)
                # 接続の切断メッセージを先に届け、推論中は排他権を保持する。
                ws.close()
                with client.websocket_connect(PATH) as second:
                    second.send_bytes(REQUEST.to_msgpack())
                    assert receive(second).error_code == "translator_busy"
                engine.session.release_step.set()
        finally:
            engine.session.release_step.set()
        assert engine.session.closed_event.wait(2)
    assert engine.session.closed == 1


@pytest.mark.parametrize("size", [32000, 320000])
def test_valid_sample(size: int) -> None:
    request = SpeechTranslatorInitializeRequest(
        session_id="test",
        direction="en2ja",
        voice_sample=bytes(size),
        voice_sample_sampling_rate=16000,
    )
    with (
        TestClient(create_app(FakeEngine())) as client,
        client.websocket_connect(PATH) as ws,
    ):
        ws.send_bytes(request.to_msgpack())
        assert receive(ws).event_type == "ready"
        ws.send_text('{"type":"finish"}')
        assert receive(ws).event_type == "done"


@pytest.mark.parametrize("payload", [b"\xc1", b"\x81", bytes(512 * 1024 + 1)])
def test_invalid_initialize_frame(payload: bytes) -> None:
    with (
        TestClient(create_app(FakeEngine())) as client,
        client.websocket_connect(PATH) as ws,
    ):
        ws.send_bytes(payload)
        assert receive(ws).error_code == "protocol_error"


def test_invalid_direction_and_unknown_key() -> None:
    data = REQUEST.model_dump()
    data["future_field"] = "allowed"
    assert (
        SpeechTranslatorInitializeRequest.from_msgpack(msgpack.packb(data)) == REQUEST
    )
    data["direction"] = "fr2ja"
    with pytest.raises(ValidationError):
        SpeechTranslatorInitializeRequest.from_msgpack(msgpack.packb(data))
