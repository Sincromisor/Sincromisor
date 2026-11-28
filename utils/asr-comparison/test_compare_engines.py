"""逐次入力の待機・終端と、成否による採点の分母を検査する。"""

from unittest.mock import patch

import pytest
from compare_engines import compare
from stream_replay import updates


def test_overrun_and_partial_tail() -> None:
    now = 0.0
    chunks = []

    def advance(seconds: float) -> None:
        nonlocal now
        now += seconds

    def decode(chunk: bytes, final: bool) -> str:
        chunks.append(chunk)
        advance(1.1 if not final else 0.125)
        return "あ"

    pcm = bytes(48000) + b"\x01\x00"
    with (
        patch("stream_replay.time.monotonic", lambda: now),
        patch("stream_replay.time.sleep", advance),
    ):
        first, last = updates(pcm, decode)
    assert b"".join(chunks) == pcm
    assert first["samples"] == 8000
    assert last["final"]
    assert last["samples"] == 24001
    assert last["processing_seconds"] == pytest.approx(1.225)
    assert last["seconds"] == pytest.approx(1.725)


def test_join_empty_failure_and_missing() -> None:
    ref = {"samples": 16000, "pcm_sha256": "abc", "reference": "はい。"}
    manifest = dict.fromkeys(("empty", "error", "missing"), ref)
    rows = [
        {**ref, "case": "empty", "status": "ok", "raw": "", "elapsed_seconds": 0.25},
        {**ref, "case": "error", "status": "error", "error": "inference"},
    ]
    clips, totals = compare(manifest, rows)
    assert totals["deletions"] == totals["characters"] == 2
    assert totals["cer"] == 1
    assert totals["missing_or_failed"] == 2
    assert clips["missing"]["status"] == "missing"
    with pytest.raises(ValueError, match="重複"):
        compare(manifest, [*rows, rows[0]])
    with pytest.raises(ValueError, match="標本または原稿"):
        compare(manifest, [{**rows[0], "pcm_sha256": "different"}])


def test_noise_transcription_and_missing_are_separate() -> None:
    ref = {"source": "人工雑音", "reference": "", "samples": 16000, "pcm_sha256": "abc"}
    manifest = dict.fromkeys(("quiet", "spurious", "missing"), ref)
    rows = [
        {**ref, "case": name, "status": "ok", "raw": raw, "elapsed_seconds": 0.25}
        for name, raw in (("quiet", ""), ("spurious", "。"))
    ]
    clips, totals = compare(manifest, rows)
    assert totals["noise_output"] == 1
    assert totals["noise_count"] == 2
    assert totals["characters"] == 0
    assert totals["cer"] is None
    assert totals["rtf"] == 0.25
    assert totals["missing_or_failed"] == 1
    assert clips["quiet"]["raw"] == ""
    assert clips["missing"]["status"] == "missing"
