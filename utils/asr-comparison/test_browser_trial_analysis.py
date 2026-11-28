"""欠測を途切れ0件にせず、別条件・不成立の直列対照を拒否する。"""

import json
import tempfile
import unittest
from pathlib import Path

import pytest
from browser_trial_analysis import (
    overlap_evidence,
    receive_continuity,
    serial_reference,
)
from test_input_validity import turn as input_turn


class TrialAnalysisTest(unittest.TestCase):
    def test_receive_missing_reset_and_actual_concealment(self):
        assert receive_continuity({}) is None
        rows = [
            {
                "id": "audio",
                "browser_ms": n * 100,
                "packets": n,
                "lost": 0,
                "concealed": n * 960,
                "samples": n * 4800,
                "jitter_delay": n * 0.5,
                "jitter_count": n,
            }
            for n in (1, 2)
        ]
        turn = {"input_observation": {"receive": rows}}
        result = receive_continuity(turn)
        assert result["concealed"] == 960
        assert result["concealment_observed"]
        rows[-1]["samples"] = 0
        assert receive_continuity(turn) is None

    def test_serial_reference_requires_matching_conditions_and_valid_measurements(self):
        run = {
            "mode": "serial",
            "turns": [{"fixture": "name", "input": {"pcm_sha256": "a"}}],
        }
        reference = {
            "trial_id": "control",
            "conditions": {"generation": {"seed": 123}},
            "browser": "browser.json",
            "browser_exit_code": 0,
            "turns": [
                {"observed": {"input_progress": True}, "phrase_to_output_ms": 100}
            ],
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "comparison.json"
            (path.parent / "browser.json").write_text(json.dumps(run))
            path.write_text(json.dumps(reference))
            assert (
                serial_reference(path, run, reference["conditions"])["trial_id"]
                == "control"
            )
            # 直列では使わない合図だけを除外し、生成条件などは引き続き一致を求める。
            assert (
                serial_reference(
                    path, run, {**reference["conditions"], "overlap_trigger": "phrase"}
                )["trial_id"]
                == "control"
            )
            with pytest.raises(ValueError, match="直列対照の条件"):
                serial_reference(path, run, {"generation": {"seed": 42}})
            reference["turns"][0]["observed"]["input_progress"] = False
            path.write_text(json.dumps(reference))
            with pytest.raises(ValueError, match="直列対照の条件"):
                serial_reference(path, run, reference["conditions"])

    def test_overlap_mode_alone_does_not_prove_overlap(self):
        run = {
            "mode": "overlap",
            "turns": [
                {"speech_id": 0, "telop_wire": [{"browser_ms": 100}]},
                {
                    **input_turn(),
                    "speech_id": 1,
                    "overlapping": True,
                    "playback": [{"browser_ms": 1000, "peak": 0.1}],
                },
            ],
        }
        result = overlap_evidence(run, [])
        assert not result["previous_playback_continued"]
        assert result["synthesis_recognition_overlap_ms"] is None
        run["turns"][0]["telop_wire"].append({"browser_ms": 900})
        assert not overlap_evidence(run, [])["previous_playback_continued"]
        run["turns"][1]["playback"][0]["browser_ms"] = 800
        assert overlap_evidence(run, [])["previous_playback_continued"]
        run["turns"][0]["audio_start"] = {"browser_ms": 700}
        run["turns"][1]["user_wire"] = [{"browser_ms": 600}]
        assert not overlap_evidence(run, [])["recognition_during_previous_playback"]
        run["turns"][1]["user_wire"].append({"browser_ms": 800})
        assert overlap_evidence(run, [])["recognition_during_previous_playback"]

    def test_processing_overlap_uses_monotonic_end_and_preserves_clock_missing(self):
        run = {
            "mode": "overlap",
            "turns": [
                {"speech_id": 0, "telop_wire": []},
                {**input_turn(), "speech_id": 1, "overlapping": True, "playback": []},
            ],
        }
        events = [
            {
                "speech_id": 0,
                "event": "synthesis_operation",
                "stage": "streaming_synthesis",
                "outcome": "success",
                "wall_ms": 2100,
                "duration_ms": 500,
            },
            {
                "speech_id": 1,
                "event": "recognition_execution",
                "wall_ms": 1700,
                "execution_ms": 300,
                "queue_wait_ms": 0,
            },
        ]
        samples = [
            {"wall_ms": wall, "monotonic_ns": mono * 1_000_000}
            for wall, mono in [
                (1000, 1000),
                (1800, 1800),
                (2000, 1900),
                (2200, 2100),
            ]
        ]
        # 合成の終了は単調2000、開始1500。認識1400〜1700との重複は200。
        result = overlap_evidence(run, events, samples)
        assert result["synthesis_recognition_overlap_ms"] == 200
        events.append(dict(events[0]))
        assert (
            overlap_evidence(run, events, samples)["synthesis_recognition_overlap_ms"]
            == 200
        )
        events.pop()
        events.append({**events[0], "wall_ms": 1900})
        partial = overlap_evidence(run, events, samples)
        assert partial["synthesis_recognition_overlap_ms"] is None
        assert partial["synthesis_recognition_observed_overlap_ms"] == 200
        assert not partial["processing_clock_complete"]
        events.pop()
        events[0]["wall_ms"] = 1900  # 時計補正区間内では終了を対応付けられない。
        result = overlap_evidence(run, events, samples)
        assert result["synthesis_recognition_overlap_ms"] is None
        assert not result["processing_clock_complete"]
        assert result["synthesis_recognition_observed_overlap_ms"] is None
        assert overlap_evidence(run, events)["synthesis_recognition_overlap_ms"] is None

    def test_cached_voice_and_query_do_not_prove_generation_overlap(self):
        run = {
            "mode": "overlap",
            "turns": [
                {"speech_id": 0, "telop_wire": []},
                {**input_turn(), "speech_id": 1, "overlapping": True, "playback": []},
            ],
        }
        samples = [{"wall_ms": n, "monotonic_ns": n * 1_000_000} for n in (1000, 2000)]
        cached = {
            "speech_id": 0,
            "event": "synthesis_processing",
            "outcome": "success",
            "cache": "redis",
            "wall_ms": 1800,
            "duration_ms": 500,
        }
        events = [
            cached,
            {**cached, "event": "synthesis_operation", "stage": "audio_query"},
            {
                "speech_id": 1,
                "event": "recognition_execution",
                "wall_ms": 1700,
                "execution_ms": 300,
                "queue_wait_ms": 0,
            },
        ]
        result = overlap_evidence(run, events, samples)
        assert result["synthesis_recognition_observed_overlap_ms"] is None
        assert not result["processing_clock_complete"]
