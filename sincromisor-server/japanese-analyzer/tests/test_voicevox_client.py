"""VOICEVOX HTTPクライアントの持続接続、動的解決、待機上限、再試行抑止と秘匿を確認する。"""

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
import requests
from japanese_analyzer.voicevox_client import (
    VoiceVoxConnectionError,
    VoiceVoxEndpoint,
    VoiceVoxEndpointUnavailableError,
    VoiceVoxInvalidResponseError,
    VoiceVoxProtocolError,
    VoiceVoxQueryClient,
    VoiceVoxTimeoutError,
)


def sample_voicevox_query(
    kana: str = "トオキョオエ/イキマ'_スカ？",
) -> dict[str, object]:
    return {
        "accent_phrases": [
            {
                "moras": [
                    {
                        "text": "ト",
                        "consonant": "t",
                        "consonant_length": 0.05,
                        "vowel": "o",
                        "vowel_length": 0.1,
                        "pitch": 5.8,
                    }
                ],
                "accent": 1,
                "pause_mora": None,
                "is_interrogative": True,
            }
        ],
        "speedScale": 1.0,
        "pitchScale": 0.0,
        "intonationScale": 1.0,
        "volumeScale": 1.0,
        "prePhonemeLength": 0.1,
        "postPhonemeLength": 0.1,
        "pauseLength": None,
        "pauseLengthScale": 1.0,
        "outputSamplingRate": 24000,
        "outputStereo": False,
        "kana": kana,
    }


def start_stub_voicevox():
    state = SimpleNamespace(
        connections=[],
        requests=[],
        status=200,
        body=json.dumps(sample_voicevox_query()).encode("utf-8"),
        delay=0.0,
        location=None,
    )

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self):  # reason: BaseHTTPRequestHandlerの規約名。
            parsed = urlsplit(self.path)
            params = parse_qs(parsed.query)
            state.connections.append(self.connection)
            state.requests.append((parsed.path, params))
            if state.delay > 0:
                time.sleep(state.delay)
            body = state.body
            self.send_response(state.status)
            if state.location is not None:
                self.send_header("Location", state.location)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except BrokenPipeError:
                pass  # 読取り時間切れの試験ではクライアントが先に切断する。

        def log_message(self, *_args):
            pass  # 要求URLをテスト出力へ出さない。

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, state


@pytest.fixture
def stub_voicevox():
    server, thread, state = start_stub_voicevox()
    try:
        yield server.server_port, state
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def test_audio_query_reuses_connection_and_validates_failures(stub_voicevox):
    port, state = stub_voicevox
    secret_text = "秘密の本文・青い鳥123"
    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint(host="127.0.0.1", port=port),
        connect_timeout=0.5,
        read_timeout=0.5,
    )
    try:
        first = client.audio_query(text="東京へ行きますか？", style_id=0)
        second = client.audio_query(text="東京へ行きますか？", style_id=3)
        assert first.kana == "トオキョオエ/イキマ'_スカ？"
        assert second.outputSamplingRate == 24000
        assert state.connections[0] is state.connections[1]
        assert state.requests[0] == (
            "/audio_query",
            {"speaker": ["0"], "text": ["東京へ行きますか？"]},
        )
        assert state.requests[1] == (
            "/audio_query",
            {"speaker": ["3"], "text": ["東京へ行きますか？"]},
        )

        # 上流503でも自動再試行せず、本文やURLを例外へ含めない。
        state.status = 503
        with pytest.raises(VoiceVoxProtocolError) as proto_error:
            client.audio_query(text=secret_text, style_id=0)
        assert proto_error.value.status_code == 503
        assert secret_text not in str(proto_error.value)
        assert str(port) not in str(proto_error.value)
        assert len(state.requests) == 3

        # リダイレクトは追跡せず、単一要求のHTTP失敗として扱う。
        state.status = 307
        state.location = f"http://127.0.0.1:{port}/audio_query?speaker=0&text=redirect"
        with pytest.raises(VoiceVoxProtocolError) as redirect_error:
            client.audio_query(text=secret_text, style_id=0)
        assert redirect_error.value.status_code == 307
        assert len(state.requests) == 4
        state.location = None

        # HTTP 200でも不正JSONなら検証例外にし、本文・URLを含めない。
        state.status = 200
        state.body = b'{"invalid": true}'
        with pytest.raises(VoiceVoxInvalidResponseError) as invalid_error:
            client.audio_query(text=secret_text, style_id=0)
        assert secret_text not in str(invalid_error.value)
        assert str(port) not in str(invalid_error.value)

        # 読取り待機上限を超えた場合も自動再試行せずtimeoutを返す。
        state.body = json.dumps(sample_voicevox_query()).encode("utf-8")
        state.delay = 0.2
        timeout_client = VoiceVoxQueryClient(
            endpoint_resolver=lambda: VoiceVoxEndpoint(host="127.0.0.1", port=port),
            connect_timeout=0.5,
            read_timeout=0.05,
        )
        try:
            before_calls = len(state.requests)
            with pytest.raises(VoiceVoxTimeoutError) as timeout_error:
                timeout_client.audio_query(text=secret_text, style_id=0)
            assert timeout_error.value.timeout_phase == "read"
            assert secret_text not in str(timeout_error.value)
            assert str(port) not in str(timeout_error.value)
            assert len(state.requests) == before_calls + 1
        finally:
            timeout_client.close()
    finally:
        client.close()


def test_dynamic_endpoint_resolver_follows_new_target():
    server_a, thread_a, state_a = start_stub_voicevox()
    server_b, thread_b, state_b = start_stub_voicevox()
    state_b.body = json.dumps(sample_voicevox_query(kana="カナB")).encode("utf-8")
    current = {
        "endpoint": VoiceVoxEndpoint(host="127.0.0.1", port=server_a.server_port)
    }
    client = VoiceVoxQueryClient(endpoint_resolver=lambda: current["endpoint"])
    try:
        first = client.audio_query(text="確認A", style_id=0)
        assert first.kana == "トオキョオエ/イキマ'_スカ？"

        current["endpoint"] = VoiceVoxEndpoint(
            host="127.0.0.1", port=server_b.server_port
        )
        second = client.audio_query(text="確認B", style_id=1)
        assert second.kana == "カナB"
        assert len(state_a.requests) == 1
        assert len(state_b.requests) == 1
    finally:
        client.close()
        for server, thread in ((server_a, thread_a), (server_b, thread_b)):
            server.shutdown()
            thread.join()
            server.server_close()


def test_resolver_failure_and_close_releases_all_thread_sessions(stub_voicevox):
    port, _state = stub_voicevox
    closed_sessions: list[requests.Session] = []

    class _TrackedSession(requests.Session):
        def close(self) -> None:
            closed_sessions.append(self)
            super().close()

    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint(host="127.0.0.1", port=port),
        session_factory=_TrackedSession,
    )
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(client.audio_query, f"文{idx}", idx) for idx in range(4)]
        for future in futures:
            future.result()

    client.close()
    assert len(closed_sessions) >= 1
    with pytest.raises(VoiceVoxConnectionError):
        client.audio_query("終了後", 0)

    none_client = VoiceVoxQueryClient(endpoint_resolver=lambda: None)
    try:
        with pytest.raises(VoiceVoxEndpointUnavailableError):
            none_client.audio_query("未解決", 0)
    finally:
        none_client.close()

    def broken_resolver():
        raise RuntimeError("secret-consul-host:8500")

    failing_client = VoiceVoxQueryClient(endpoint_resolver=broken_resolver)
    try:
        with pytest.raises(VoiceVoxEndpointUnavailableError) as error:
            failing_client.audio_query("失敗", 0)
        assert "secret-consul-host" not in str(error.value)
    finally:
        failing_client.close()


def test_non_finite_numbers_and_body_read_timeouts_and_bounded_pool():
    # 非有限数値、ヘッダー後の本文読取りタイムアウト、分割送信の全体期限超過、プール上限を検証する。
    class SpecialHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self):  # reason: BaseHTTPRequestHandlerの規約名。
            params = parse_qs(urlsplit(self.path).query)
            speaker = params["speaker"][0]
            base = json.dumps(sample_voicevox_query()).encode("utf-8")
            if speaker == "1":
                body = base.replace(b'"speedScale": 1.0', b'"speedScale": 1e400')
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if speaker == "2":
                body = base.replace(b'"pitch": 5.8', b'"pitch": 1e400')
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if speaker == "3":
                # ヘッダー送信後に本文を止めて、ヘッダー後タイムアウトを再現する。
                self.send_response(200)
                self.send_header("Content-Length", str(len(base)))
                self.end_headers()
                self.wfile.flush()
                time.sleep(0.25)
                return
            if speaker == "4":
                # 40ms間隔で少量ずつ送り、全体読取り上限(100ms)を超過させる。
                self.send_response(200)
                self.send_header("Content-Length", str(len(base)))
                self.end_headers()
                try:
                    for idx in range(0, len(base), 40):
                        self.wfile.write(base[idx : idx + 40])
                        self.wfile.flush()
                        time.sleep(0.04)
                except OSError:
                    pass
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(base)))
            self.end_headers()
            self.wfile.write(base)

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), SpecialHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    created: list[requests.Session] = []
    closed: list[requests.Session] = []

    class _TrackedSession(requests.Session):
        def __init__(self) -> None:
            super().__init__()
            created.append(self)

        def close(self) -> None:
            closed.append(self)
            super().close()

    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint("127.0.0.1", server.server_port),
        connect_timeout=0.5,
        read_timeout=0.1,
        max_idle_sessions=2,
        session_factory=_TrackedSession,
    )
    try:
        with pytest.raises(VoiceVoxInvalidResponseError):
            client.audio_query("非有限スカラー", 1)
        with pytest.raises(VoiceVoxInvalidResponseError):
            client.audio_query("非有限モーラ", 2)

        with pytest.raises(VoiceVoxTimeoutError) as body_timeout:
            client.audio_query("ヘッダー後停止", 3)
        assert body_timeout.value.timeout_phase == "read"

        started = time.monotonic()
        with pytest.raises(VoiceVoxTimeoutError) as trickle_timeout:
            client.audio_query("分割送信超過", 4)
        assert trickle_timeout.value.timeout_phase == "read"
        assert time.monotonic() - started < 0.35

        # 6並列実行してもアイドル保持上限(2)を超えるSessionは即時に閉じられる。
        with ThreadPoolExecutor(max_workers=6) as pool:
            for future in [
                pool.submit(client.audio_query, f"並列{i}", 0) for i in range(6)
            ]:
                future.result()
        open_count = len(created) - len(closed)
        assert open_count <= 2
    finally:
        client.close()
        server.shutdown()
        thread.join()
        server.server_close()

    assert len(closed) == len(created)
    with pytest.raises(ValueError, match="finite"):
        VoiceVoxQueryClient(
            endpoint_resolver=lambda: None,
            connect_timeout=float("inf"),
        )


def test_accent_phrases_and_engine_manifest_sampling_rate():
    state = SimpleNamespace(
        manifest_status=200,
        manifest_body=json.dumps({"default_sampling_rate": 44100}).encode("utf-8"),
        manifest_calls=0,
        accent_status=200,
        accent_body=json.dumps(
            [
                {
                    "moras": [
                        {
                            "text": "ア",
                            "consonant": None,
                            "consonant_length": None,
                            "vowel": "a",
                            "vowel_length": 0.1,
                            "pitch": 5.5,
                        }
                    ],
                    "accent": 1,
                    "pause_mora": None,
                    "is_interrogative": False,
                }
            ]
        ).encode(),
        accent_calls=[],
    )

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):  # reason: BaseHTTPRequestHandlerの規約名。
            if urlsplit(self.path).path == "/engine_manifest":
                state.manifest_calls += 1
                self.send_response(state.manifest_status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(state.manifest_body)))
                self.end_headers()
                self.wfile.write(state.manifest_body)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):  # reason: BaseHTTPRequestHandlerの規約名。
            parsed = urlsplit(self.path)
            if parsed.path == "/accent_phrases":
                state.accent_calls.append(parse_qs(parsed.query))
                self.send_response(state.accent_status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(state.accent_body)))
                self.end_headers()
                self.wfile.write(state.accent_body)
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint("127.0.0.1", server.server_port)
    )
    try:
        phrases, sr = client.accent_phrases_and_sampling_rate("ア'", 0, is_kana=True)
        assert len(phrases) == 1
        assert sr == 44100
        assert state.manifest_calls == 1
        assert state.accent_calls[-1] == {
            "speaker": ["0"],
            "text": ["ア'"],
            "is_kana": ["true"],
        }
        # キャッシュにより2回目以降は/engine_manifestを再取得しない。
        _phrases2, sr2 = client.accent_phrases_and_sampling_rate("ア'", 1, is_kana=True)
        assert sr2 == 44100
        assert state.manifest_calls == 1

        # 空のaccent_phrasesや非有限数値はVoiceVoxInvalidResponseErrorで拒否する。
        state.accent_body = b"[]"
        with pytest.raises(VoiceVoxInvalidResponseError):
            client.accent_phrases("ア'", 0, is_kana=True)

        state.accent_body = (
            '[{"moras":[{"text":"ア","consonant":null,"consonant_length":null,'
            '"vowel":"a","vowel_length":1e400,"pitch":5.5}],"accent":1,'
            '"pause_mora":null,"is_interrogative":false}]'
        ).encode()
        with pytest.raises(VoiceVoxInvalidResponseError):
            client.accent_phrases("ア'", 0, is_kana=True)

        # /engine_manifestが404の互換エンジンは既定24000Hzへフォールバックする。
        client_404 = VoiceVoxQueryClient(
            endpoint_resolver=lambda: VoiceVoxEndpoint("127.0.0.1", server.server_port)
        )
        try:
            state.manifest_status = 404
            state.manifest_body = b'{"detail":"not found"}'
            assert client_404.default_sampling_rate() == 24000
        finally:
            client_404.close()

        # /engine_manifestが503の場合は上流障害としてVoiceVoxProtocolErrorをそのまま返す。
        client_503 = VoiceVoxQueryClient(
            endpoint_resolver=lambda: VoiceVoxEndpoint("127.0.0.1", server.server_port)
        )
        try:
            state.manifest_status = 503
            with pytest.raises(VoiceVoxProtocolError) as err:
                client_503.default_sampling_rate()
            assert err.value.status_code == 503
        finally:
            client_503.close()
    finally:
        client.close()
        server.shutdown()
        thread.join()
        server.server_close()
