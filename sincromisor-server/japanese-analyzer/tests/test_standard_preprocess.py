"""標準解析の前処理、版の分離とログへの記録をHTTP境界で確認する。"""

import json
from pathlib import Path

import requests
from japanese_analyzer.analyzer import VoiceVoxStandardAnalyzer
from japanese_analyzer.query_api import create_analyzer_app
from japanese_analyzer.reading_dictionary import ReadingDictionary
from japanese_analyzer.text_normalizer import prepare_reading_text
from japanese_analyzer.voicevox_client import VoiceVoxEndpoint, VoiceVoxQueryClient
from test_query_api import capture_sincro_jsonl_logs, run_uvicorn_app
from test_voicevox_client import start_stub_voicevox


def test_temperature_and_fraction_variants() -> None:
    text = "気温は-3℃、−３°C、４゜Ｃ。ケーキを3/4食べた"
    standard = prepare_reading_text(text, mode="voicevox")
    assert (
        standard.reading_text
        == "気温はマイナス3度、マイナス３度、４度。ケーキを4ぶんの3食べた"
    )
    assert standard.normalization_applied_count == 6
    assert (
        prepare_reading_text(text).reading_text
        == "気温はマイナス3℃、マイナス３℃、４℃。ケーキを4分の3食べた"
    )


def test_standard_preprocessing_http_and_redaction(tmp_path: Path) -> None:
    csv = tmp_path / "dictionary.csv"
    csv.write_text("surface,yomi\nTestWord,てすとわーど\n", encoding="utf-8")
    dictionary = ReadingDictionary.load_from_csv(csv)
    server, thread, state = start_stub_voicevox()
    endpoint = VoiceVoxEndpoint("127.0.0.1", server.server_port)
    original = "TestWordの気温は-3℃"
    try:
        for rules, use_dict, expected in [
            (False, False, original),
            (True, False, "TestWordの気温はマイナス3度"),
            (False, True, "テストワードの気温は-3℃"),
            (True, True, "テストワードの気温はマイナス3度"),
        ]:
            analyzer = VoiceVoxStandardAnalyzer(
                VoiceVoxQueryClient(endpoint_resolver=lambda: endpoint),
                dictionary=dictionary if use_dict else None,
                enable_normalization_rules=rules,
            )
            version = f"voicevox-v1-r_{'r3' if rules else 'off'}-d_{dictionary.fingerprint if use_dict else 'none'}"
            assert analyzer.status().analyzer_version == version
            with (
                capture_sincro_jsonl_logs() as log,
                run_uvicorn_app(create_analyzer_app(analyzer)) as url,
            ):
                res = requests.post(
                    f"{url}/api/v1/JapaneseAnalyzer/voicevox/audio_query",
                    json={"text": original, "style_id": 0},
                    timeout=5,
                )
                assert res.status_code == 200
                assert res.headers["X-Analyzer-Version"] == version
                assert res.headers["X-Analyzer-Mode"] == "voicevox"
                assert res.headers["X-Analyzer-Fallback"] == "false"
                assert state.requests[-1] == (
                    "/audio_query",
                    {"text": [expected], "speaker": ["0"]},
                )
                logs = log.getvalue()
                assert all(
                    value not in logs
                    for value in (
                        original,
                        expected,
                        res.json()["kana"],
                        "/audio_query?",
                    )
                )
                event = next(
                    row
                    for row in map(json.loads, logs.splitlines())
                    if row.get("event") == "audio_query_request"
                )
                assert event["dictionary_applied_count"] == int(use_dict)
                assert event["normalization_applied_count"] == (2 if rules else 0)
    finally:
        server.shutdown()
        thread.join()
        server.server_close()
