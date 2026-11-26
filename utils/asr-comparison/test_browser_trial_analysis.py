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
        assert overlap_evidence(run, [])["previous_playback_continued"]
