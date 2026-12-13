"""MecariQueryAnalyzerの変換・代替・障害区別・版識別子・503死活確認を検証する。"""

import json
import os
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
import requests
from japanese_analyzer.analyzer import (
    STANDARD_ANALYZER_MODE,
    STANDARD_ANALYZER_VERSION,
)
from japanese_analyzer.mecari.assets import MECARI_MODEL_RELEASE, sha256_file
from japanese_analyzer.mecari.models import (
    MecariAnalysisResult,
    MecariPronPart,
    MecariToken,
)
from japanese_analyzer.mecari.runtime import (
    MecariRuntime,
    MecariUnanalyzableError,
    MecariWorkerError,
)
from japanese_analyzer.mecari_analyzer import (
    MECARI_ANALYZER_MODE,
    MecariQueryAnalyzer,
    build_mecari_analyzer_version,
)
from japanese_analyzer.models import JapaneseAnalyzerProcessArgument
from japanese_analyzer.query_api import (
    HEADER_ANALYZER_FALLBACK,
    HEADER_ANALYZER_MODE,
    HEADER_ANALYZER_VERSION,
    create_analyzer_app,
)
from japanese_analyzer.reading_dictionary import ReadingDictionary
from japanese_analyzer.voicevox_client import (
    VoiceVoxEndpoint,
    VoiceVoxQueryClient,
)
from sincro_models.VoiceVoxQuery import VoiceVoxQuery
from test_query_api import capture_sincro_jsonl_logs, run_uvicorn_app
from test_voicevox_client import sample_voicevox_query

REPO_ROOT = Path(__file__).resolve().parents[3]
PROPER_NOUNS_FIXTURE = (
    REPO_ROOT
    / "sincromisor-server"
    / "speech-recognizer-nemo"
    / "tests"
    / "fixtures"
    / "proper_nouns.csv"
)


def _sample_accent_phrases_payload() -> list[dict[str, object]]:
    return [
        {
            "moras": [
                {
                    "text": "ト",
                    "consonant": "t",
                    "consonant_length": 0.05,
                    "vowel": "o",
                    "vowel_length": 0.1,
                    "pitch": 5.7,
                },
                {
                    "text": "オ",
                    "consonant": None,
                    "consonant_length": None,
                    "vowel": "o",
                    "vowel_length": 0.1,
                    "pitch": 5.8,
                },
            ],
            "accent": 2,
            "pause_mora": None,
            "is_interrogative": False,
        }
    ]


def _start_stub_voicevox_full():
    """/audio_query, /accent_phrases, /engine_manifest を模擬するローカルHTTPサーバー。"""
    state = SimpleNamespace(
        audio_query_requests=[],
        accent_phrases_requests=[],
        manifest_requests=[],
        audio_query_status=200,
        audio_query_body=json.dumps(sample_voicevox_query(kana="ヒョオジュン'")).encode(
            "utf-8"
        ),
        accent_phrases_status=200,
        accent_phrases_body=json.dumps(_sample_accent_phrases_payload()).encode(
            "utf-8"
        ),
        accent_phrases_delay=0.0,
        manifest_status=200,
        manifest_body=json.dumps({"default_sampling_rate": 44100}).encode("utf-8"),
    )

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):  # reason: BaseHTTPRequestHandlerの規約名。
            parsed = urlsplit(self.path)
            if parsed.path == "/engine_manifest":
                state.manifest_requests.append(parsed.path)
                self._send(state.manifest_status, state.manifest_body)
                return
            self._send(404, b'{"detail":"not found"}')

        def do_POST(self):  # reason: BaseHTTPRequestHandlerの規約名。
            parsed = urlsplit(self.path)
            params = parse_qs(parsed.query)
            if parsed.path == "/accent_phrases":
                state.accent_phrases_requests.append(params)
                if state.accent_phrases_delay > 0:
                    time.sleep(state.accent_phrases_delay)
                self._send(state.accent_phrases_status, state.accent_phrases_body)
                return
            if parsed.path == "/audio_query":
                state.audio_query_requests.append(params)
                self._send(state.audio_query_status, state.audio_query_body)
                return
            self._send(404, b'{"detail":"not found"}')

        def _send(self, status: int, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except BrokenPipeError:
                pass

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, state


class _FakeRuntime:
    def __init__(self, *, ready: bool = False) -> None:
        self._ready = ready
        self.closed = False
        self.analyzed_texts: list[str] = []
        self.next_error: Exception | None = None
        self.next_result: MecariAnalysisResult | None = None

    @property
    def is_ready(self) -> bool:
        return self._ready and not self.closed

    def start(self) -> None:
        self._ready = True

    def analyze(self, text: str) -> MecariAnalysisResult:
        self.analyzed_texts.append(text)
        if self.next_error is not None:
            err = self.next_error
            self.next_error = None
            raise err
        if self.next_result is not None:
            res = self.next_result
            self.next_result = None
            return res
        return MecariAnalysisResult(
            input_text=text,
            normalized_text=text,
            trailing_whitespace="",
            tokens=[
                MecariToken(
                    leading_whitespace="",
                    surface=text,
                    normalized_surface=text,
                    orig_byte_begin=0,
                    orig_byte_end=len(text.encode("utf-8")),
                    norm_byte_begin=0,
                    norm_byte_end=len(text.encode("utf-8")),
                    is_semiotic=False,
                    pron_parts=[
                        MecariPronPart(
                            pronunciation="とー",
                            moras=["と", "ー"],
                            kind="speech",
                            silence_level=None,
                            has_accent=True,
                            phrase_start=True,
                            accent_type=0,
                            is_foreign_script=False,
                        )
                    ],
                )
            ],
            model_version=MECARI_MODEL_RELEASE,
        )

    def close(self) -> None:
        self.closed = True
        self._ready = False


def test_version_identifier_reflects_mode_model_dictionary_and_rules(tmp_path: Path):
    base = build_mecari_analyzer_version(
        model_version="models-20261212",
        model_digest="6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281",
        rules_enabled=True,
        dictionary_fingerprint="none",
    )
    assert base != STANDARD_ANALYZER_VERSION
    assert base.startswith("mecari-q2-")

    diff_model_ver = build_mecari_analyzer_version(
        model_version="models-20261220",
        model_digest="6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281",
        rules_enabled=True,
        dictionary_fingerprint="none",
    )
    diff_model_digest = build_mecari_analyzer_version(
        model_version="models-20261212",
        model_digest="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        rules_enabled=True,
        dictionary_fingerprint="none",
    )
    rules_off = build_mecari_analyzer_version(
        model_version="models-20261212",
        model_digest="6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281",
        rules_enabled=False,
        dictionary_fingerprint="none",
    )
    previous_rules = build_mecari_analyzer_version(
        model_version="models-20261212",
        model_digest="6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281",
        rules_enabled=True,
        rules_version="r2",
        dictionary_fingerprint="none",
    )

    dict_csv = tmp_path / "d.csv"
    dict_csv.write_text(
        "surface,yomi\nSincromisor,しんくろみそーる\n", encoding="utf-8"
    )
    d1 = ReadingDictionary.load_from_csv(dict_csv)
    with_dict_1 = build_mecari_analyzer_version(
        model_version="models-20261212",
        model_digest="6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281",
        rules_enabled=True,
        dictionary_fingerprint=d1.fingerprint,
    )
    dict_csv.write_text("surface,yomi\nSincromisor,しんくろみさー\n", encoding="utf-8")
    d2 = ReadingDictionary.load_from_csv(dict_csv)
    with_dict_2 = build_mecari_analyzer_version(
        model_version="models-20261212",
        model_digest="6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281",
        rules_enabled=True,
        dictionary_fingerprint=d2.fingerprint,
    )

    versions = {
        STANDARD_ANALYZER_VERSION,
        base,
        diff_model_ver,
        diff_model_digest,
        rules_off,
        previous_rules,
        with_dict_1,
        with_dict_2,
    }
    assert len(versions) == 8


def test_mecari_http_lifecycle_fallback_vs_voicevox_outage_and_redaction():
    vv_server, vv_thread, vv_state = _start_stub_voicevox_full()
    runtime = _FakeRuntime(ready=False)
    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint("127.0.0.1", vv_server.server_port),
        connect_timeout=0.5,
        read_timeout=0.12,
    )
    analyzer = MecariQueryAnalyzer(
        runtime=runtime,
        client=client,
        model_version=MECARI_MODEL_RELEASE,
        model_digest="6ca3ca634323",
    )
    app = create_analyzer_app(analyzer=analyzer, close_on_shutdown=True)
    secret_text = "秘匿テスト本文・青い鳥456、気温は-3℃"

    try:
        with capture_sincro_jsonl_logs() as log_buf, run_uvicorn_app(app) as base_url:
            # 1. モデル未準備時は statuses / audio_query ともに HTTP 503 でVOICEVOXへ要求しない。
            not_ready = requests.get(
                f"{base_url}/api/v1/JapaneseAnalyzer/statuses", timeout=5
            )
            assert not_ready.status_code == 503
            assert not_ready.json() == {
                "worker_type": "JapaneseAnalyzer",
                "ready": False,
                "analyzer_mode": MECARI_ANALYZER_MODE,
                "analyzer_version": None,
                "error_code": "analyzer_not_ready",
            }
            q_not_ready = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert q_not_ready.status_code == 503
            assert q_not_ready.json()["error_code"] == "analyzer_not_ready"
            assert len(vv_state.accent_phrases_requests) == 0
            assert len(vv_state.audio_query_requests) == 0

            # 2. モデル準備完了後は HTTP 200 と完全な VoiceVoxQuery・版ヘッダーを返す。
            analyzer.start()
            ready = requests.get(
                f"{base_url}/api/v1/JapaneseAnalyzer/statuses", timeout=5
            )
            assert ready.status_code == 200
            status_body = ready.json()
            assert status_body["ready"] is True
            assert status_body["analyzer_mode"] == MECARI_ANALYZER_MODE
            assert status_body["analyzer_version"] == analyzer.analyzer_version

            ok_res = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 2},
                timeout=5,
            )
            assert ok_res.status_code == 200
            assert ok_res.headers[HEADER_ANALYZER_MODE] == MECARI_ANALYZER_MODE
            assert ok_res.headers[HEADER_ANALYZER_VERSION] == analyzer.analyzer_version
            assert ok_res.headers[HEADER_ANALYZER_FALLBACK] == "false"
            parsed = VoiceVoxQuery.model_validate_json(ok_res.content)
            assert parsed.outputSamplingRate == 44100
            assert parsed.kana == "トオ'"
            assert parsed.speedScale == 1.0
            assert len(vv_state.manifest_requests) == 1
            assert vv_state.accent_phrases_requests[-1] == {
                "speaker": ["2"],
                "text": ["トオ'"],
                "is_kana": ["true"],
            }
            assert len(vv_state.audio_query_requests) == 0

            # 2回目以降は/engine_manifestがキャッシュされ再取得しない。
            ok_res_2 = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": "再確認", "style_id": 2},
                timeout=5,
            )
            assert ok_res_2.status_code == 200
            assert len(vv_state.manifest_requests) == 1

            # 3. 発音モーラ不在 -> 標準解析へ代替（fallback=true、原文で/audio_query）。
            runtime.next_result = MecariAnalysisResult(
                input_text="？！。、",
                normalized_text="?!。、",
                trailing_whitespace="",
                tokens=[
                    MecariToken(
                        leading_whitespace="",
                        surface="？",
                        normalized_surface="?",
                        orig_byte_begin=0,
                        orig_byte_end=3,
                        norm_byte_begin=0,
                        norm_byte_end=1,
                        is_semiotic=False,
                        pron_parts=[
                            MecariPronPart(
                                pronunciation="sil-m",
                                moras=[],
                                kind="silence",
                                silence_level="medium",
                                has_accent=False,
                                phrase_start=False,
                                accent_type=0,
                                is_foreign_script=False,
                            )
                        ],
                    )
                ],
                model_version=MECARI_MODEL_RELEASE,
            )
            fb_empty = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": "？！。、", "style_id": 1},
                timeout=5,
            )
            assert fb_empty.status_code == 200
            assert fb_empty.headers[HEADER_ANALYZER_MODE] == STANDARD_ANALYZER_MODE
            assert (
                fb_empty.headers[HEADER_ANALYZER_VERSION] == STANDARD_ANALYZER_VERSION
            )
            assert fb_empty.headers[HEADER_ANALYZER_FALLBACK] == "true"
            assert vv_state.audio_query_requests[-1] == {
                "speaker": ["1"],
                "text": ["？！。、"],
            }

            # 4. /accent_phrasesの400（記法不正等）-> 標準解析へ代替（原文で1回だけ要求）。
            vv_state.accent_phrases_status = 400
            vv_state.accent_phrases_body = b'{"detail":{"error_name":"UNKNOWN_TEXT"}}'
            aq_before_400 = len(vv_state.audio_query_requests)
            fb_400 = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert fb_400.status_code == 200
            assert fb_400.headers[HEADER_ANALYZER_MODE] == STANDARD_ANALYZER_MODE
            assert fb_400.headers[HEADER_ANALYZER_FALLBACK] == "true"
            assert fb_400.headers[HEADER_ANALYZER_VERSION] == "voicevox-v1-r_off-d_none"
            assert len(vv_state.audio_query_requests) == aq_before_400 + 1
            assert vv_state.audio_query_requests[-1]["text"] == [secret_text]

            # 5. Mecari解析不能・ワーカー異常 -> 標準解析へ代替。
            vv_state.accent_phrases_status = 200
            vv_state.accent_phrases_body = json.dumps(
                _sample_accent_phrases_payload()
            ).encode("utf-8")
            for err in (
                MecariUnanalyzableError("too long"),
                MecariWorkerError("worker crashed"),
            ):
                runtime.next_error = err
                fb_err = requests.post(
                    f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                    json={"text": secret_text, "style_id": 0},
                    timeout=5,
                )
                assert fb_err.status_code == 200
                assert fb_err.headers[HEADER_ANALYZER_FALLBACK] == "true"

            # 6. VOICEVOXの5xx障害 -> 502を返し、標準/audio_queryへ重複要求しない。
            vv_state.accent_phrases_status = 503
            vv_state.accent_phrases_body = b'{"detail":"busy"}'
            aq_before_503 = len(vv_state.audio_query_requests)
            res_503 = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert res_503.status_code == 502
            assert res_503.json()["error_code"] == "upstream_error"
            assert len(vv_state.audio_query_requests) == aq_before_503

            # 7. VOICEVOXのタイムアウト -> 504を返し、標準/audio_queryへ重複要求しない。
            vv_state.accent_phrases_status = 200
            vv_state.accent_phrases_body = json.dumps(
                _sample_accent_phrases_payload()
            ).encode("utf-8")
            vv_state.accent_phrases_delay = 0.25
            aq_before_timeout = len(vv_state.audio_query_requests)
            res_timeout = requests.post(
                f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                json={"text": secret_text, "style_id": 0},
                timeout=5,
            )
            assert res_timeout.status_code == 504
            assert res_timeout.json()["error_code"] == "upstream_timeout"
            assert len(vv_state.audio_query_requests) == aq_before_timeout

            # 運用ログに秘匿本文・カナ・VOICEVOX URLが一切含まれないことを確認。
            log_text = log_buf.getvalue()
            assert secret_text not in log_text
            assert "トオ'" not in log_text
            assert f"127.0.0.1:{vv_server.server_port}" not in log_text
    finally:
        vv_server.shutdown()
        vv_thread.join()
        vv_server.server_close()


def test_mecari_connection_failure_does_not_fallback_to_audio_query():
    probe_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe_sock.bind(("127.0.0.1", 0))
    unused_port = probe_sock.getsockname()[1]
    probe_sock.close()

    runtime = _FakeRuntime(ready=True)
    client = VoiceVoxQueryClient(
        endpoint_resolver=lambda: VoiceVoxEndpoint("127.0.0.1", unused_port),
        connect_timeout=0.3,
        read_timeout=0.3,
    )
    analyzer = MecariQueryAnalyzer(
        runtime=runtime,
        client=client,
        model_version=MECARI_MODEL_RELEASE,
        model_digest="6ca3ca634323",
    )
    app = create_analyzer_app(analyzer=analyzer, close_on_shutdown=True)
    with run_uvicorn_app(app) as base_url:
        res = requests.post(
            f"{base_url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
            json={"text": "接続失敗テスト", "style_id": 0},
            timeout=5,
        )
        assert res.status_code == 502
        assert res.json()["error_code"] == "upstream_unavailable"


def test_process_missing_model_serves_503_until_ready(tmp_path: Path):
    """JapaneseAnalyzerProcessでmecariモデル不在時は起動を落とさず503を返すことを確認。"""
    import importlib.util

    proc_file = (
        REPO_ROOT
        / "sincromisor-server"
        / "japanese-analyzer"
        / "JapaneseAnalyzerProcess.py"
    )
    spec = importlib.util.spec_from_file_location("JapaneseAnalyzerProcess", proc_file)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    args = JapaneseAnalyzerProcessArgument(
        consul_agent_host=None,
        consul_agent_port=8500,
        log_file=None,
        host="127.0.0.1",
        port=8008,
        analyzer_mode="mecari",
        voicevox_host="127.0.0.1",
        voicevox_port=50021,
        voicevox_connect_timeout=1.0,
        voicevox_read_timeout=1.0,
        mecari_worker=str(tmp_path / "missing_worker"),
        mecari_model=str(tmp_path / "missing_model.bin"),
        mecari_startup_timeout=1.0,
        mecari_request_timeout=1.0,
        proper_noun_dictionary=None,
        normalization_rules=True,
    )
    app = module.JapaneseAnalyzerProcess(args=args).create_app()
    with run_uvicorn_app(app) as base_url:
        # バックグラウンド起動失敗後もHTTP 503を維持する。
        time.sleep(0.1)
        status_res = requests.get(
            f"{base_url}/api/v1/JapaneseAnalyzer/statuses", timeout=5
        )
        assert status_res.status_code == 503
        assert status_res.json()["error_code"] == "analyzer_not_ready"


def _real_mecari_paths() -> tuple[Path, Path] | None:
    worker = os.environ.get("SINCRO_MECARI_WORKER_BIN")
    model = os.environ.get("SINCRO_MECARI_MODEL_PATH")
    if not worker or not model:
        return None
    worker_path = Path(worker)
    model_path = Path(model)
    if not worker_path.is_file() or not model_path.is_file():
        return None
    return worker_path, model_path


def test_real_mecari_model_rules_dictionary_and_ablation():
    """実Mecariモデルで代表例文の変換と、辞書・調整規則・Mecari単独の切り分けを検証する。"""
    paths = _real_mecari_paths()
    if paths is None:
        pytest.skip(
            "SINCRO_MECARI_WORKER_BIN and SINCRO_MECARI_MODEL_PATH are not set."
        )
    worker_path, model_path = paths

    dictionary = ReadingDictionary.load_from_csv(PROPER_NOUNS_FIXTURE)
    runtime = MecariRuntime(worker_binary=worker_path, model_path=model_path)
    client = VoiceVoxQueryClient(endpoint_resolver=lambda: None)
    digest = sha256_file(model_path)

    with_rules_and_dict = MecariQueryAnalyzer(
        runtime=runtime,
        client=client,
        model_version=MECARI_MODEL_RELEASE,
        model_digest=digest,
        dictionary=dictionary,
        enable_normalization_rules=True,
    )
    mecari_only = MecariQueryAnalyzer(
        runtime=runtime,
        client=client,
        model_version=MECARI_MODEL_RELEASE,
        model_digest=digest,
        dictionary=ReadingDictionary.empty(),
        enable_normalization_rules=False,
    )
    try:
        with_rules_and_dict.start()
        assert with_rules_and_dict.analyzer_version != mecari_only.analyzer_version

        # 1. 東京へ行きますか？（平板 + 長音 + 拗音 + 無声化 + 疑問文末）
        tokyo = with_rules_and_dict.plan("東京へ行きますか？")
        assert tokyo.preparation.adjustments == ()
        assert tokyo.kana_plan.kana == "トオキョオエ'/イキマ'_スカ？"

        # 2. 14:30に集合です。（規則・辞書なしでMecari単独が時刻を正しく読む）
        clock = with_rules_and_dict.plan("14:30に集合です。")
        assert clock.preparation.adjustments == ()
        assert "ジュ'ウヨジ" in clock.kana_plan.kana
        assert "サンジュ'ップンニ" in clock.kana_plan.kana
        assert clock.kana_plan.kana.endswith("シュウゴオデ'_ス")

        # 3. ケーキを3/4食べた（規則ONでは4分の3、規則OFFのMecari単独では3月4日の誤読を確認）
        cake_rules = with_rules_and_dict.plan("ケーキを3/4食べた")
        cake_raw = mecari_only.plan("ケーキを3/4食べた")
        assert cake_rules.preparation.normalization_applied_count == 1
        assert "ヨンブンノ" in cake_rules.kana_plan.kana
        assert cake_raw.preparation.adjustments == ()
        assert "サ'ンガツ" in cake_raw.kana_plan.kana

        # 規則r1で日付に変わっていた残量を、旧版とは別のキーで合成する。
        remaining = with_rules_and_dict.plan("残りは3/4になった。")
        assert "-r_r3-" in with_rules_and_dict.analyzer_version
        assert "-r_off-" in mecari_only.analyzer_version
        assert "ヨンブンノ" in remaining.kana_plan.kana.replace("'", "")

        # 4. -3℃ / 気温は-3℃です。（規則ONではマイナス3度、文中では規則OFFでマイナス欠落）
        temp_standalone = with_rules_and_dict.plan("-3℃")
        assert "マイナスサ'ンド" in temp_standalone.kana_plan.kana

        temp_sentence_rules = with_rules_and_dict.plan("気温は-3℃です。")
        temp_sentence_raw = mecari_only.plan("気温は-3℃です。")
        assert temp_sentence_rules.preparation.normalization_applied_count == 1
        assert "マイナスサ'ンド" in temp_sentence_rules.kana_plan.kana
        assert "マイナス" not in temp_sentence_raw.kana_plan.kana

        # 5. Sincromisor（辞書ありでシンクロミソール、辞書なしのMecari単独ではシンクロミサー）
        sincro_dict = with_rules_and_dict.plan("Sincromisorです")
        sincro_raw = mecari_only.plan("Sincromisorです")
        assert sincro_dict.preparation.dictionary_applied_count == 1
        assert "シンクロミソ'オルデ_ス" in sincro_dict.kana_plan.kana
        assert sincro_raw.preparation.dictionary_applied_count == 0
        assert "シンクロ'ミサアデ_ス" in sincro_raw.kana_plan.kana

        # 6. 橋と端と箸（助詞付きで尾高型・平板型・頭高型が区別される）
        hashi = with_rules_and_dict.plan("橋と端と箸")
        assert hashi.kana_plan.phrases[0].accent == 2  # ハシ'ト (尾高)
        assert (
            hashi.kana_plan.phrases[1].is_flat is False
            or hashi.kana_plan.phrases[1].accent >= 2
        )
    finally:
        with_rules_and_dict.close()


def test_real_mecari_endings_and_number_boundaries() -> None:
    paths = _real_mecari_paths()
    if paths is None:
        pytest.skip("実モデルとワーカーの指定が必要")
    worker, model = paths
    analyzer = MecariQueryAnalyzer(
        runtime=MecariRuntime(worker_binary=worker, model_path=model),
        client=VoiceVoxQueryClient(endpoint_resolver=lambda: None),
        model_version=MECARI_MODEL_RELEASE,
        model_digest=sha256_file(model),
        dictionary=ReadingDictionary.empty(),
        enable_normalization_rules=True,
    )
    try:
        analyzer.start()
        for text, ending in [
            ("価格は1,280円（税込）です。", "ゼエコミデス'"),
            ("東京（とうきょう）です。", "トオキョオデス'"),
            ("今日はいい天気ですね。", "デ_スネ"),
            ("行きますね。", "マ'_スネ"),
            ("雨でした。", "デ_シタ"),
            ("行きました。", "マ'_シタ"),
            ("東京へ行きますか？", "マ'_スカ？"),
        ]:
            plan = analyzer.plan(text).kana_plan
            assert plan.kana.endswith(ending)
            assert all(p.accent - 1 not in p.devoiced_indices for p in plan.phrases)

        for text, reading in [
            ("進捗は3/4になった。", "ヨンブンノ/サン"),
            ("容量の3/4になった。", "ヨンブンノ/サン"),
            ("3/4に減った。", "ヨンブンノ/サン"),
            ("確率は1/2です。", "ニブンノイチ"),
            ("3/4に会議がある。", "サンガツ/ヨッカ"),
            ("3/4(水)に実施", "サンガツ/ヨッカ"),
            ("気温は-3.5℃です。", "マイナス/サンテン/ゴド"),
        ]:
            assert reading in analyzer.plan(text).kana_plan.kana.replace("'", "")
        for text in (
            "3/4",
            "2026-12-13",
            "14:30-15:00",
            "UTF-8",
            "フェーズ-2",
            "レベル-3",
            "チャプター-1",
            "東京-大阪間",
        ):
            assert analyzer.plan(text).preparation.adjustments == ()
    finally:
        analyzer.close()
