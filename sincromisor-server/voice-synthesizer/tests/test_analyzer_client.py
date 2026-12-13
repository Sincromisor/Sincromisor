"""解析先切替、再送制限、保存条件と接続資源を両合成経路で検査する。"""

import json
import logging
from importlib import import_module
from threading import Event
from unittest.mock import MagicMock, Mock

import pytest
import requests
from test_cache_promotion import cache_result
from test_cache_writer import request as make_request
from test_streaming_audio import query, wav_bytes
from voice_synthesizer.analyzer_client import AnalyzerError
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager


def response(status=200):
    result = query()
    result.kana = "非公開カナ"
    result.outputSamplingRate = 24000
    return MagicMock(
        status_code=status,
        content=result.model_dump_json().encode(),
        headers={
            "X-Analyzer-Mode": "custom",
            "X-Analyzer-Version": "v1",
            "X-Analyzer-Fallback": "false",
        },
    )


def create(monkeypatch, session, direct):
    module = import_module("voice_synthesizer.VoiceSynthesizer.VoiceCacheManager")
    monkeypatch.setattr(module, "Redis", Mock())
    monkeypatch.setattr(module.boto3, "client", Mock())
    monkeypatch.setattr(requests, "Session", Mock(side_effect=[session, direct]))
    return VoiceCacheManager(
        "unused",
        1,
        "unused",
        1,
        "unused",
        1,
        "fixture",
        "fixture",
        cache_writer=Mock(),
        analyzer_referrer=Mock(),
    )


@pytest.fixture
def client(monkeypatch, caplog):
    monkeypatch.setenv("SINCRO_LOG_SYNTHESIS_ENABLED", "false")
    caplog.set_level(logging.INFO)
    session, direct = MagicMock(), Mock()
    manager = create(monkeypatch, session, direct)
    manager.analyzer.referrer.get_random_worker.return_value = Mock(
        service_address="private-url", service_port=1
    )
    session.get.return_value.__enter__.return_value = Mock(
        status_code=200,
        content=json.dumps(
            {
                "worker_type": "JapaneseAnalyzer",
                "ready": True,
                "analyzer_mode": "custom",
                "analyzer_version": "v1",
            }
        ).encode(),
    )
    session.post.return_value.__enter__.return_value = response()
    manager.load_cached_voice = Mock(return_value=None)
    manager.vsynth.audio_query = Mock(side_effect=lambda **_: query())
    wav = wav_bytes(b"\1\0" * 4800)
    manager.vsynth.query_synthesis = Mock(return_value=wav)
    manager.vsynth.query_synthesis_stream = Mock(side_effect=lambda *_: iter_wav(wav))
    try:
        yield manager
    finally:
        manager.close()
        session.close.assert_called_once()
        direct.close.assert_called_once()
        for private in ("非公開カナ", "テスト用音声", "private-url", "http://"):
            assert private not in caplog.text


def iter_wav(wav):
    yield wav


@pytest.fixture(params=[True, False], ids=["stream", "complete"])
def run(client, request):
    def execute(cancelled=None):
        req = make_request()
        if request.param:
            context = StreamContext(1, cancelled or Event(), {"speech_id": 8})
            chunks = list(client.stream_voice(req, context))
            assert chunks[0].message == req.message
            assert chunks[-1].final
        else:
            result = client.get_voice(req, cancelled=cancelled)
            assert result.message == req.message

    return execute


def test_query_and_hit(client, run):
    run()
    session = client.analyzer.session
    session.post.assert_called_once_with(
        "http://private-url:1/api/v1/JapaneseAnalyzer/voicevox/audio_query",
        json={"text": "テスト用音声", "style_id": 3},
        timeout=(5, 30),
        allow_redirects=False,
        stream=True,
    )
    writer = client.cache_writer
    assert writer.submit_generated.call_count + writer.submit.call_count == 1
    client.load_cached_voice.return_value = cache_result()
    run()
    client.analyzer.referrer.get_random_worker.assert_called_once_with(
        worker_type="JapaneseAnalyzer"
    )
    session.get.assert_called_once()
    session.post.assert_called_once()
    client.vsynth.audio_query.assert_not_called()


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "lookup",
        "invalid",
        "unready",
        "connect",
        "timeout",
        "503",
        "internal",
        "changed",
        "headers",
    ],
)
def test_fallback_and_no_save(client, run, fault, caplog):
    session = client.analyzer.session
    status = session.get.return_value.__enter__.return_value
    post = session.post.return_value.__enter__.return_value
    match fault:
        case "missing":
            client.analyzer.referrer.get_random_worker.return_value = None
        case "lookup":
            client.analyzer.referrer.get_random_worker.side_effect = RuntimeError(
                "private-url"
            )
        case "invalid":
            status.content = b"private-url"
        case "unready":
            status.status_code = 503
        case "connect":
            session.post.side_effect = requests.ConnectionError("private-url")
        case "timeout":
            session.post.side_effect = requests.ReadTimeout("private-url")
        case "503":
            post.status_code = 503
        case "internal":
            post.headers["X-Analyzer-Fallback"] = "true"
        case "changed":
            post.headers["X-Analyzer-Version"] = "v2"
        case "headers":
            post.headers.clear()
    run()
    direct = fault not in {"internal", "changed", "headers"}
    assert session.post.call_count == int(
        fault not in {"missing", "lookup", "invalid", "unready"}
    )
    assert client.vsynth.audio_query.call_count == int(direct)
    client.cache_writer.submit_generated.assert_not_called()
    client.cache_writer.submit.assert_not_called()
    events = [r.msg for r in caplog.records if isinstance(r.msg, dict)]
    op = next(e for e in events if e.get("event") == "synthesis_operation")
    assert op["query_source"] == ("direct" if direct else "japanese_analyzer")
    assert op["fallback"] is (None if fault == "headers" else fault != "changed")
    if direct:
        assert any(e.get("peer") == "japanese_analyzer" for e in events)


@pytest.mark.parametrize("status", [422, 502, 504, 500, 307, 200])
def test_no_resend(client, run, caplog, status):
    session = client.analyzer.session
    post = session.post.return_value.__enter__.return_value
    post.status_code = status
    post.content = b"private-url"
    with pytest.raises(
        (AnalyzerError, VoiceCacheManager.VoiceSynthesizerServerException)
    ):
        run()
    session.post.assert_called_once()
    client.vsynth.audio_query.assert_not_called()
    assert caplog.records[-1].msg["peer"] == "japanese_analyzer"


@pytest.mark.parametrize("stage", ["fallback", "query", "filter"])
def test_cancel(client, run, stage):
    cancelled = Event()
    session = client.analyzer.session

    def post(*args, **kwargs):
        if stage != "filter":
            cancelled.set()
        return session.post.return_value

    session.post.side_effect = post
    if stage == "fallback":
        session.post.return_value.__enter__.return_value.status_code = 503
    if stage == "filter":

        def stop(q):
            cancelled.set()
            return q

        client.vsynth.query_filter = stop
    with pytest.raises(
        (InterruptedError, VoiceCacheManager.VoiceSynthesizerServerException)
    ):
        run(cancelled)
    session.post.assert_called_once()
    client.vsynth.audio_query.assert_not_called()
    client.vsynth.query_synthesis.assert_not_called()
    client.vsynth.query_synthesis_stream.assert_not_called()


def test_partial_initialization(monkeypatch):
    session = Mock()
    with pytest.raises(RuntimeError, match="init"):
        create(monkeypatch, session, RuntimeError("init"))
    session.close.assert_called_once()
