"""HTTP契約、応答ヘッダー、状態遷移、エラー分類、本文・URL秘匿を実Uvicornで確認する。"""

import io
import json
import logging
import logging.config
import socket
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass

import requests
import uvicorn
from japanese_analyzer.analyzer import (
    STANDARD_ANALYZER_MODE,
    STANDARD_ANALYZER_VERSION,
    AnalysisResult,
    AnalyzerNotReadyError,
    AnalyzerStatus,
    AnalyzerUnavailableError,
    VoiceVoxStandardAnalyzer,
)
from japanese_analyzer.query_api import (
    HEADER_ANALYZER_FALLBACK,
    HEADER_ANALYZER_MODE,
    HEADER_ANALYZER_VERSION,
    create_analyzer_app,
)
from japanese_analyzer.voicevox_client import (
    VoiceVoxEndpoint,
    VoiceVoxQueryClient,
)
from sincro_config import SincromisorLoggerConfig
from sincro_models.VoiceVoxQuery import VoiceVoxQuery
from test_voicevox_client import sample_voicevox_query, start_stub_voicevox


@contextmanager
def run_uvicorn_app(app):
    """実Uvicornを空きポートで起動し、共通JSONLログと終了時lifespanまで検証する。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(16)
    port = sock.getsockname()[1]

    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_config=None,
        lifespan="on",
    )
    server = uvicorn.Server(config)
    server.install_signal_handlers = lambda: None
    thread = threading.Thread(
        target=server.run, kwargs={"sockets": [sock]}, daemon=True
    )
    thread.start()

    deadline = time.monotonic() + 5.0
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.01)
    assert server.started, "Uvicorn server did not start in time"
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(timeout=5.0)
        sock.close()


@contextmanager
def capture_sincro_jsonl_logs():
    """SincromisorLoggerConfigの実フォーマッタ・フィルタを通してJSONL出力を捕捉し、終了後に復元する。"""
    buffer = io.StringIO()
    root = logging.getLogger()
    saved_root_handlers = root.handlers[:]
    saved_root_level = root.level
    logger_names = (
        "uvicorn",
        "uvicorn.error",
        "uvicorn.access",
        "sincro.JapaneseAnalyzer",
        "sincro.access",
    )
    saved_loggers = {
        name: (
            logging.getLogger(name).handlers[:],
            logging.getLogger(name).filters[:],
            logging.getLogger(name).propagate,
            logging.getLogger(name).level,
        )
        for name in logger_names
    }
    logging.config.dictConfig(
        SincromisorLoggerConfig.generate(
            log_file=None,
            stdout=True,
            probe_service="JapaneseAnalyzer",
        )
    )
    stream_handler = root.handlers[0]
    assert isinstance(stream_handler, logging.StreamHandler)
    stream_handler.setStream(buffer)
    try:
        yield buffer
    finally:
        root.handlers[:] = saved_root_handlers
        root.setLevel(saved_root_level)
        for name, (handlers, filters, propagate, level) in saved_loggers.items():
            target = logging.getLogger(name)
            target.handlers[:] = handlers
            target.filters[:] = filters
            target.propagate = propagate
            target.setLevel(level)


def test_statuses_audio_query_headers_errors_and_redaction(monkeypatch):
    vv_server, vv_thread, vv_state = start_stub_voicevox()
    secret_text = "秘匿対象テキスト・青い鳥999"
    secret_kana = "ヒミツタイショオカナ"
    vv_state.body = json.dumps(sample_voicevox_query(kana=secret_kana)).encode("utf-8")

    closed = {"flag": False}
    endpoint = VoiceVoxEndpoint(host="127.0.0.1", port=vv_server.server_port)
    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: endpoint,
        connect_timeout=0.5,
        read_timeout=0.1,
    )
    analyzer = VoiceVoxStandardAnalyzer(
        client=client, ready=False, enable_normalization_rules=False
    )
    original_close = analyzer.close

    def tracked_close() -> None:
        closed["flag"] = True
        original_close()

    monkeypatch.setattr(analyzer, "close", tracked_close)
    app = create_analyzer_app(analyzer=analyzer, close_on_shutdown=True)

    try:
        with (
            capture_sincro_jsonl_logs() as log_buffer,
            run_uvicorn_app(app) as base_url,
        ):
            # 準備未完了時は statuses・audio_query ともに 503 を返し、VOICEVOXへ要求しない。
            not_ready_status = requests.get(
                f"{base_url}/api/v1/JapaneseAnalyzer/statuses", timeout=5
            )
            assert not_ready_status.status_code == 503
            assert not_ready_status.json() == {
                "worker_type": "JapaneseAnalyzer",
                "ready": False,
                "analyzer_mode": STANDARD_ANALYZER_MODE,
                "analyzer_version": None,
                "error_code": "analyzer_not_ready",
            }
            not_ready_query = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert not_ready_query.status_code == 503
            assert not_ready_query.json()["error_code"] == "analyzer_not_ready"
            assert secret_text not in not_ready_query.text
            assert len(vv_state.requests) == 0

            # 準備完了後は statuses が 200 と方式・版を返し、POSTのヘッダーと一致する。
            analyzer.set_ready(True)
            ready_status = requests.get(
                f"{base_url}/api/v1/JapaneseAnalyzer/statuses", timeout=5
            )
            assert ready_status.status_code == 200
            status_body = ready_status.json()
            assert status_body == {
                "worker_type": "JapaneseAnalyzer",
                "ready": True,
                "analyzer_mode": STANDARD_ANALYZER_MODE,
                "analyzer_version": STANDARD_ANALYZER_VERSION,
            }

            ok_res = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 3},
                timeout=5,
            )
            assert ok_res.status_code == 200
            assert ok_res.headers[HEADER_ANALYZER_MODE] == status_body["analyzer_mode"]
            assert (
                ok_res.headers[HEADER_ANALYZER_VERSION]
                == status_body["analyzer_version"]
            )
            assert ok_res.headers[HEADER_ANALYZER_FALLBACK] == "false"
            parsed_query = VoiceVoxQuery.model_validate_json(ok_res.content)
            assert parsed_query.kana == secret_kana
            assert vv_state.requests[-1] == (
                "/audio_query",
                {"speaker": ["3"], "text": [secret_text]},
            )

            # 入力不正はすべて 422 とし、VOICEVOXへ要求せず本文も応答へ返さない。
            calls_before_invalid = len(vv_state.requests)
            invalid_payloads: list[tuple[str | None, object]] = [
                (None, {"text": "", "style_id": 0}),
                (None, {"text": "  \t\n ", "style_id": 0}),
                (None, {"text": secret_text}),
                (None, {"style_id": 0}),
                (None, {"text": secret_text, "style_id": 0, "speaker": 0}),
                (None, {"text": 12345, "style_id": 0}),
                (None, {"text": secret_text, "style_id": "0"}),
                (None, {"text": secret_text, "style_id": True}),
                (None, {"text": secret_text, "style_id": 1.5}),
                (None, {"text": secret_text, "style_id": -1}),
                (None, {"text": secret_text, "style_id": 2_147_483_648}),
                (f'{{"text": "{secret_text}", "style_id": ', None),
                (f'{{"text": "{secret_text}\\ud800", "style_id": 0}}', None),
            ]
            for raw_body, json_body in invalid_payloads:
                if raw_body is not None:
                    res = requests.post(
                        f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                        data=raw_body.encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        timeout=5,
                    )
                else:
                    res = requests.post(
                        f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                        json=json_body,
                        timeout=5,
                    )
                assert res.status_code == 422
                assert res.json()["error_code"] == "invalid_request"
                assert secret_text not in res.text
            assert len(vv_state.requests) == calls_before_invalid

            # 末尾スラッシュ付き要求で307リダイレクトによるURL反映を行わず、固定404を返す。
            slash_res = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query/?secret=leak-check",
                json={"text": secret_text, "style_id": 0},
                allow_redirects=False,
                timeout=5,
            )
            assert slash_res.status_code == 404
            assert "location" not in {k.lower() for k in slash_res.headers}
            assert "leak-check" not in slash_res.text
            assert secret_text not in slash_res.text

            # VOICEVOXの503は解析サービス自身の503と区別して502に変換し、再試行しない。
            vv_state.status = 503
            before_503 = len(vv_state.requests)
            upstream_503 = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert upstream_503.status_code == 502
            assert upstream_503.json()["error_code"] == "upstream_error"
            assert secret_text not in upstream_503.text
            assert str(vv_server.server_port) not in upstream_503.text
            assert len(vv_state.requests) == before_503 + 1

            # VOICEVOXが不正JSONを返した場合は502。
            vv_state.status = 200
            vv_state.body = b"not-json"
            invalid_vv = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert invalid_vv.status_code == 502
            assert invalid_vv.json()["error_code"] == "upstream_invalid_response"
            assert secret_text not in invalid_vv.text

            # VOICEVOXがタイムアウトした場合は504とし、再試行しない。
            vv_state.body = json.dumps(sample_voicevox_query(kana=secret_kana)).encode(
                "utf-8"
            )
            vv_state.delay = 0.25
            before_timeout = len(vv_state.requests)
            timeout_res = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert timeout_res.status_code == 504
            assert timeout_res.json()["error_code"] == "upstream_timeout"
            assert secret_text not in timeout_res.text
            assert str(vv_server.server_port) not in timeout_res.text
            assert len(vv_state.requests) == before_timeout + 1

            # 運用ログに本文・カナ・VOICEVOX URLが一切含まれないことを確認する。
            log_text = log_buffer.getvalue()
            assert secret_text not in log_text
            assert secret_kana not in log_text
            assert f"127.0.0.1:{vv_server.server_port}" not in log_text
            assert "/audio_query?" not in log_text
            parsed_logs = [
                json.loads(line) for line in log_text.splitlines() if line.strip()
            ]
            assert any(
                row.get("event") == "audio_query_request"
                and row.get("outcome") == "success"
                and row.get("analyzer_mode") == STANDARD_ANALYZER_MODE
                and row.get("analyzer_version") == STANDARD_ANALYZER_VERSION
                for row in parsed_logs
            )
            assert any(
                row.get("event") == "audio_query_request"
                and row.get("peer") == "voicevox"
                and row.get("reason") == "timeout"
                and row.get("http_status") == 504
                for row in parsed_logs
            )
            assert any(
                row.get("event") == "health_probe"
                and row.get("probe_target") == "JapaneseAnalyzer"
                and row.get("outcome") == "failure"
                and row.get("http_status") == 503
                for row in parsed_logs
            )
            assert any(
                row.get("event") == "health_probe"
                and row.get("probe_target") == "JapaneseAnalyzer"
                and row.get("outcome") == "recovered"
                and row.get("http_status") == 200
                for row in parsed_logs
            )

        assert closed["flag"] is True
    finally:
        vv_server.shutdown()
        vv_thread.join()
        vv_server.server_close()


@dataclass
class _StubAnalyzer:
    mode: str = "mecari"
    version: str = "mecari-v1"
    ready: bool = True
    fallback: bool = False
    raise_error: Exception | None = None

    def status(self) -> AnalyzerStatus:
        return AnalyzerStatus(
            ready=self.ready,
            analyzer_mode=self.mode,
            analyzer_version=self.version if self.ready else None,
        )

    def analyze(self, text: str, style_id: int) -> AnalysisResult:
        if self.raise_error is not None:
            raise self.raise_error
        if not self.ready:
            raise AnalyzerNotReadyError("not ready")
        return AnalysisResult(
            query=VoiceVoxQuery.model_validate(sample_voicevox_query()),
            analyzer_mode="voicevox" if self.fallback else self.mode,
            analyzer_version=STANDARD_ANALYZER_VERSION
            if self.fallback
            else self.version,
            fallback=self.fallback,
        )

    def close(self) -> None:
        return


def test_fallback_header_and_unavailable_status():
    stub = _StubAnalyzer(fallback=True)
    app = create_analyzer_app(analyzer=stub, close_on_shutdown=False)

    with run_uvicorn_app(app) as base_url:
        res = requests.post(
            f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
            json={"text": "東京へ行きますか？", "style_id": 0},
            timeout=5,
        )
        assert res.status_code == 200
        assert res.headers[HEADER_ANALYZER_MODE] == "voicevox"
        assert res.headers[HEADER_ANALYZER_VERSION] == STANDARD_ANALYZER_VERSION
        assert res.headers[HEADER_ANALYZER_FALLBACK] == "true"

        stub.raise_error = AnalyzerUnavailableError("backend unavailable")
        unavailable = requests.post(
            f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
            json={"text": "東京へ行きますか？", "style_id": 0},
            timeout=5,
        )
        assert unavailable.status_code == 503
        assert unavailable.json()["error_code"] == "analyzer_unavailable"

        stub.raise_error = RuntimeError("secret-internal-detail")
        internal_err = requests.post(
            f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
            json={"text": "秘匿本文777", "style_id": 0},
            timeout=5,
        )
        assert internal_err.status_code == 500
        assert internal_err.json()["error_code"] == "internal_error"
        assert "secret-internal-detail" not in internal_err.text
        assert "秘匿本文777" not in internal_err.text


def test_upstream_connection_failure_returns_502_without_leak():
    # 未使用ポートへ接続させ、接続拒否を502かつ秘匿維持で返すことを確認する。
    probe_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe_sock.bind(("127.0.0.1", 0))
    unused_port = probe_sock.getsockname()[1]
    probe_sock.close()

    secret_text = "接続失敗時秘匿本文888"
    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint(host="127.0.0.1", port=unused_port),
        connect_timeout=0.5,
        read_timeout=0.5,
    )
    analyzer = VoiceVoxStandardAnalyzer(client=client, ready=True)
    app = create_analyzer_app(analyzer=analyzer, close_on_shutdown=True)

    with capture_sincro_jsonl_logs() as log_buffer, run_uvicorn_app(app) as base_url:
        res = requests.post(
            f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
            json={"text": secret_text, "style_id": 0},
            timeout=5,
        )
        assert res.status_code == 502
        assert res.json()["error_code"] == "upstream_unavailable"
        assert secret_text not in res.text
        assert str(unused_port) not in res.text

        log_text = log_buffer.getvalue()
        assert secret_text not in log_text
        assert str(unused_port) not in log_text


def test_internal_error_redacted_in_isolated_uvicorn_process():
    """別プロセスで共通JSONLログと実Uvicornを起動し、500例外ログに本文・例外値が出ないことを確認する。"""
    script = """
import json, logging.config, socket, threading, time
import requests, uvicorn
from japanese_analyzer.analyzer import AnalyzerStatus
from japanese_analyzer.query_api import create_analyzer_app
from sincro_config import SincromisorLoggerConfig

class BrokenAnalyzer:
    def status(self):
        return AnalyzerStatus(ready=True, analyzer_mode="voicevox", analyzer_version="voicevox-v1")
    def analyze(self, text, style_id):
        raise RuntimeError(f"secret-exception-{text}")
    def close(self):
        return

logging.config.dictConfig(
    SincromisorLoggerConfig.generate(log_file=None, stdout=True, probe_service="JapaneseAnalyzer")
)
sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
sock.bind(("127.0.0.1", 0))
sock.listen(8)
port = sock.getsockname()[1]
server = uvicorn.Server(
    uvicorn.Config(create_analyzer_app(BrokenAnalyzer()), host="127.0.0.1", port=port, log_config=None)
)
server.install_signal_handlers = lambda: None
thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
thread.start()
while not server.started:
    time.sleep(0.01)
try:
    res = requests.post(
        f"http://127.0.0.1:{port}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
        json={"text": "分離プロセス秘匿本文555", "style_id": 0},
        timeout=5,
    )
    assert res.status_code == 500
    assert res.json()["error_code"] == "internal_error"
    assert "分離プロセス秘匿本文555" not in res.text
    assert "secret-exception" not in res.text
finally:
    server.should_exit = True
    thread.join(timeout=5)
    sock.close()
"""
    run = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        check=True,
    )
    assert run.stderr == ""
    assert "分離プロセス秘匿本文555" not in run.stdout
    assert "secret-exception" not in run.stdout
    rows = [json.loads(line) for line in run.stdout.splitlines() if line.strip()]
    assert any(
        row.get("event") == "audio_query_request"
        and row.get("http_status") == 500
        and row.get("reason") == "internal_error"
        for row in rows
    )
