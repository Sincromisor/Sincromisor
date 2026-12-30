"""解析先切替、タイムアウト分離、時限復帰、保存条件と接続資源を両合成経路で検査する。"""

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
from voice_synthesizer.analyzer_client import (
    DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS,
    DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS,
    DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS,
    AnalyzerClientConfig,
    AnalyzerError,
)
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager, VoiceSynthesizer


def response(status=200, *, version="v1"):
    result = query()
    result.kana = "非公開カナ"
    result.outputSamplingRate = 24000
    return MagicMock(
        status_code=status,
        content=result.model_dump_json().encode(),
        headers={
            "X-Analyzer-Mode": "custom",
            "X-Analyzer-Version": version,
            "X-Analyzer-Fallback": "false",
        },
    )


def status_response(status=200, *, version="v1"):
    return Mock(
        status_code=status,
        content=json.dumps(
            {
                "worker_type": "JapaneseAnalyzer",
                "ready": True,
                "analyzer_mode": "custom",
                "analyzer_version": version,
            }
        ).encode(),
    )


def create(monkeypatch, session, direct, *, analyzer_config=None):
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
        analyzer_config=analyzer_config,
    )


@pytest.fixture
def fake_clock(monkeypatch):
    """単調時計を決定論的に進めるためのテスト用時計を提供する。"""
    now = [100.0]
    module = import_module("voice_synthesizer.analyzer_client")
    monkeypatch.setattr(module, "monotonic", lambda: now[0])

    def advance(seconds: float) -> float:
        now[0] += seconds
        return now[0]

    return advance


@pytest.fixture
def client(monkeypatch, caplog, fake_clock):
    monkeypatch.setenv("SINCRO_LOG_SYNTHESIS_ENABLED", "false")
    caplog.set_level(logging.INFO)
    session, direct = MagicMock(), Mock()
    manager = create(monkeypatch, session, direct)
    manager.analyzer.referrer.get_random_worker.return_value = Mock(
        service_address="private-url", service_port=1
    )
    session.get.return_value.__enter__.return_value = status_response()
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
    def execute(cancelled=None, *, speech_id=8):
        req = make_request()
        req.speech_id = speech_id
        if request.param:
            context = StreamContext(1, cancelled or Event(), {"speech_id": speech_id})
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
    expected_timeout = (
        DEFAULT_ANALYZER_CONNECT_TIMEOUT_SECONDS,
        DEFAULT_ANALYZER_READ_TIMEOUT_SECONDS,
    )
    assert VoiceSynthesizer.HTTP_TIMEOUT == (5, 30)
    assert expected_timeout != VoiceSynthesizer.HTTP_TIMEOUT
    session.get.assert_called_once_with(
        "http://private-url:1/api/v1/JapaneseAnalyzer/statuses",
        timeout=expected_timeout,
        allow_redirects=False,
        stream=True,
    )
    session.post.assert_called_once_with(
        "http://private-url:1/api/v1/JapaneseAnalyzer/voicevox/audio_query",
        json={"text": "テスト用音声", "style_id": 3},
        timeout=expected_timeout,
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


def test_custom_analyzer_timeout_separated_from_voicevox(monkeypatch):
    session, direct = MagicMock(), Mock()
    custom = AnalyzerClientConfig(
        connect_timeout=0.75, read_timeout=2.25, recovery_cooldown=5.0
    )
    manager = create(monkeypatch, session, direct, analyzer_config=custom)
    try:
        manager.analyzer.referrer.get_random_worker.return_value = Mock(
            service_address="private-url", service_port=1
        )
        session.get.return_value.__enter__.return_value = status_response()
        session.post.return_value.__enter__.return_value = response()
        manager.load_cached_voice = Mock(return_value=None)
        wav = wav_bytes(b"\1\0" * 4800)
        manager.vsynth.query_synthesis = Mock(return_value=wav)

        manager.get_voice(make_request())

        session.get.assert_called_once_with(
            "http://private-url:1/api/v1/JapaneseAnalyzer/statuses",
            timeout=(0.75, 2.25),
            allow_redirects=False,
            stream=True,
        )
        session.post.assert_called_once_with(
            "http://private-url:1/api/v1/JapaneseAnalyzer/voicevox/audio_query",
            json={"text": "テスト用音声", "style_id": 3},
            timeout=(0.75, 2.25),
            allow_redirects=False,
            stream=True,
        )
        assert VoiceSynthesizer.HTTP_TIMEOUT == (5, 30)
    finally:
        manager.close()
        session.close.assert_called_once()
        direct.close.assert_called_once()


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
        fb = next(e for e in events if e.get("event") == "synthesis_query_fallback")
        assert fb["peer"] == "japanese_analyzer"
        assert fb["action"] == "fallback"
        assert fb["cooldown_seconds"] == DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS


@pytest.mark.parametrize("fault", ["503", "timeout", "connect"])
def test_cooldown_skip_and_utterance_boundary_recovery(
    client, run, fake_clock, caplog, fault
):
    session = client.analyzer.session
    if fault == "503":
        session.post.return_value.__enter__.return_value = response(status=503)
    elif fault == "timeout":
        session.post.side_effect = requests.ReadTimeout("private-url")
    else:
        session.post.side_effect = requests.ConnectionError("private-url")

    # 1. 初回発話(speech_id=8)で障害発生: 即座に直接接続へ代替し保存しない。
    run(speech_id=8)
    assert client.vsynth.audio_query.call_count == 1
    assert client.cache_writer.submit_generated.call_count == 0
    assert client.cache_writer.submit.call_count == 0
    assert client.analyzer.referrer.get_random_worker.call_count == 1
    # prepare成功後にqueryで失敗した初回は解析版キャッシュの読取りのみ1回行われる。
    assert client.load_cached_voice.call_count == 1

    # 障害解消を模擬しつつ、クールダウン未経過の別発話(speech_id=9)を実行。
    session.post.side_effect = None
    session.post.return_value.__enter__.return_value = response(version="v2")
    session.get.return_value.__enter__.return_value = status_response(version="v2")
    fake_clock(5.0)
    run(speech_id=9)
    assert client.analyzer.referrer.get_random_worker.call_count == 1
    assert session.get.call_count == 1
    assert session.post.call_count == 1
    assert client.vsynth.audio_query.call_count == 2
    # 未復帰中は直接用キーも含めてキャッシュ参照・保存を抑止する。
    assert client.load_cached_voice.call_count == 1
    assert client.cache_writer.submit_generated.call_count == 0
    assert client.cache_writer.submit.call_count == 0

    # クールダウン経過後でも、直前に直接代替で開始した発話(speech_id=9)の続報チャンクは
    # 発話途中での読み変化を避けるため再探索を見送る。
    fake_clock(DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS)
    run(speech_id=9)
    assert client.analyzer.referrer.get_random_worker.call_count == 1
    assert client.vsynth.audio_query.call_count == 3
    assert client.load_cached_voice.call_count == 1
    assert client.cache_writer.submit_generated.call_count == 0
    assert client.cache_writer.submit.call_count == 0

    # クールダウン経過後の新しい発話境界(speech_id=10)で再探索・版照合し自律復帰する。
    run(speech_id=10)
    assert client.analyzer.referrer.get_random_worker.call_count == 2
    assert session.get.call_count == 2
    assert session.post.call_count == 2
    assert client.vsynth.audio_query.call_count == 3
    assert client.load_cached_voice.call_count == 2
    assert (
        client.cache_writer.submit_generated.call_count
        + client.cache_writer.submit.call_count
        == 1
    )

    events = [r.msg for r in caplog.records if isinstance(r.msg, dict)]
    skip_reasons = [
        e["reason"]
        for e in events
        if e.get("event") == "synthesis_query_fallback" and e.get("action") == "skip"
    ]
    assert skip_reasons == ["cooldown", "same_speech"]
    recovery = next(e for e in events if e.get("event") == "synthesis_query_recovery")
    assert recovery["outcome"] == "recovered"
    assert recovery["stage"] == "audio_query"
    assert recovery["peer"] == "japanese_analyzer"
    assert recovery["analyzer_mode"] == "custom"
    assert recovery["analyzer_version"] == "v2"


@pytest.mark.parametrize("retry_fault", ["missing", "unready", "post_503"])
def test_recovery_failure_reenters_cooldown_and_later_recovers(
    client, run, fake_clock, caplog, retry_fault
):
    session = client.analyzer.session
    # 1. 初回で503によりクールダウンへ入る。
    session.post.return_value.__enter__.return_value = response(status=503)
    run(speech_id=1)

    # 2. クールダウン経過後の新発話で復帰試行するが再度失敗する。
    fake_clock(DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS + 1.0)
    if retry_fault == "missing":
        client.analyzer.referrer.get_random_worker.return_value = None
    elif retry_fault == "unready":
        session.get.return_value.__enter__.return_value = status_response(status=503)
    else:
        session.get.return_value.__enter__.return_value = status_response(version="v2")
        session.post.return_value.__enter__.return_value = response(
            status=503, version="v2"
        )
    run(speech_id=2)
    assert client.vsynth.audio_query.call_count == 2
    assert client.cache_writer.submit_generated.call_count == 0
    assert client.cache_writer.submit.call_count == 0

    # 3. 再失敗直後はクールダウン中のため別発話でもスキップする。
    client.analyzer.referrer.get_random_worker.return_value = Mock(
        service_address="private-url", service_port=2
    )
    session.get.return_value.__enter__.return_value = status_response(version="v3")
    session.post.return_value.__enter__.return_value = response(version="v3")
    fake_clock(1.0)
    run(speech_id=3)
    assert client.analyzer.referrer.get_random_worker.call_count == 2
    assert client.vsynth.audio_query.call_count == 3

    # 4. 再クールダウン経過後の新発話で復帰に成功し保存を再開する。
    fake_clock(DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS)
    run(speech_id=4)
    assert client.analyzer.referrer.get_random_worker.call_count == 3
    assert client.vsynth.audio_query.call_count == 3
    assert (
        client.cache_writer.submit_generated.call_count
        + client.cache_writer.submit.call_count
        == 1
    )

    events = [r.msg for r in caplog.records if isinstance(r.msg, dict)]
    assert any(
        e.get("event") == "synthesis_query_fallback"
        and e.get("action") == "fallback"
        and e.get("recovery_attempt") is True
        for e in events
    )
    # 復帰試行の失敗段階（post_503含む）では偽の復帰ログを出さず、最終成功時に1回だけ記録する。
    recoveries = [e for e in events if e.get("event") == "synthesis_query_recovery"]
    assert len(recoveries) == 1
    assert recoveries[0]["stage"] == "audio_query"
    assert recoveries[0]["analyzer_version"] == "v3"


def test_recovery_confirmed_on_cache_hit(client, run, fake_clock, caplog):
    """復帰試行時に解析版キャッシュが命中した場合も自律復帰を記録する。"""
    session = client.analyzer.session
    session.post.return_value.__enter__.return_value = response(status=503)
    run(speech_id=1)

    fake_clock(DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS + 1.0)
    session.get.return_value.__enter__.return_value = status_response(version="v2")
    client.load_cached_voice.return_value = cache_result()
    run(speech_id=2)

    assert session.post.call_count == 1
    events = [r.msg for r in caplog.records if isinstance(r.msg, dict)]
    recovery = next(e for e in events if e.get("event") == "synthesis_query_recovery")
    assert recovery["outcome"] == "recovered"
    assert recovery["stage"] == "cache"
    assert recovery["analyzer_version"] == "v2"


def test_recovery_cancel_keeps_disabled_state(client, run, fake_clock):
    session = client.analyzer.session
    session.post.return_value.__enter__.return_value = response(status=503)
    run(speech_id=1)

    fake_clock(DEFAULT_ANALYZER_RECOVERY_COOLDOWN_SECONDS + 1.0)
    cancelled = Event()

    def lookup_and_cancel(**_kwargs):
        cancelled.set()
        return Mock(service_address="private-url", service_port=2)

    client.analyzer.referrer.get_random_worker.side_effect = lookup_and_cancel
    with pytest.raises(
        (InterruptedError, VoiceCacheManager.VoiceSynthesizerServerException)
    ):
        run(cancelled=cancelled, speech_id=2)

    # 取消後に直接代替は実行されず、次要求で正常に再復帰できる。
    assert client.vsynth.audio_query.call_count == 1
    client.analyzer.referrer.get_random_worker.side_effect = None
    client.analyzer.referrer.get_random_worker.return_value = Mock(
        service_address="private-url", service_port=2
    )
    session.post.return_value.__enter__.return_value = response()
    run(speech_id=3)
    assert (
        client.cache_writer.submit_generated.call_count
        + client.cache_writer.submit.call_count
        == 1
    )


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
