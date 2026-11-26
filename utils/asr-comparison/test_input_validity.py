"""予定だけ・入力停止・送信欠測を成功へ補わないための回帰試験。"""

import unittest
from copy import deepcopy

from input_validity import audio_to_browser, input_validity
from trial_clock import browser_to_host, wall_window_valid


def turn() -> dict:
    """音声スレッドと送信統計の両方が進んだ最小の観測を作る。"""
    return {
        "input": {"samples": 16000, "sample_rate": 16000, "voiced_samples": 8000},
        "input_observation": {
            "ended": True,
            "processed_samples": 16000,
            "voiced_samples": 8000,
            "first_voiced_audio_ms": 100,
            "last_voiced_audio_ms": 900,
            "error": None,
            "clocks": [
                {
                    "audio_ms": t,
                    "browser_ms": t + 100,
                    "width_ms": 1,
                    "state": "running",
                }
                for t in (0, 500, 1000)
            ],
            "transport": [
                {
                    "id": "a",
                    "packets": n,
                    "bytes": n * 100,
                    "energy": n / 10,
                    "duration": n,
                }
                for n in (0, 2)
            ],
        },
    }


class InputValidityTest(unittest.TestCase):
    def test_requires_actual_samples_and_transport(self):
        good = turn()
        assert input_validity(good)["status"] == "valid"
        assert (
            input_validity({"input": good["input"]})["status"] == "observation_missing"
        )
        for field, value in [
            ("ended", False),
            ("processed_samples", 15999),
            ("voiced_samples", 0),
            ("transport", []),
        ]:
            bad = deepcopy(good)
            bad["input_observation"][field] = value
            assert input_validity(bad)["status"] != "valid"
        bad = deepcopy(good)
        bad["input_observation"]["transport"][-1]["energy"] = 0
        assert input_validity(bad)["status"] == "input_transport_invalid"

    def test_sparse_audio_clock_observation_keeps_its_uncertainty(self):
        clocks = turn()["input_observation"]["clocks"]
        clocks[-1]["browser_ms"] += 1000
        assert audio_to_browser(900, clocks)["uncertainty_ms"] >= 750
        assert audio_to_browser(1200, clocks) is None

    def test_host_clock_mapping_rejects_missing_and_clock_rate_change(self):
        a = {"browser_ms": 0, "host_monotonic_ms": 1000, "round_trip_ms": 2}
        b = {"browser_ms": 1000, "host_monotonic_ms": 2000, "round_trip_ms": 2}
        assert browser_to_host(500, {"clock_before": a, "clock_after": b}) == 1500
        assert browser_to_host(500, {"clock_before": a}) is None
        b["host_monotonic_ms"] += 100
        assert browser_to_host(500, {"clock_before": a, "clock_after": b}) is None

    def test_cumulative_audio_clock_stop_is_invalid_even_after_complete_send(self):
        bad = turn()
        clocks = bad["input_observation"]["clocks"]
        clocks[1:1] = [
            {"audio_ms": 0, "browser_ms": t, "width_ms": 0, "state": "running"}
            for t in (300, 500, 700)
        ]
        clocks[-2]["browser_ms"] = 1200
        clocks[-1]["browser_ms"] = 1700
        result = input_validity(bad)
        assert result["clock_stopped"]
        assert result["last_voiced"] is None

    def test_changed_source_and_insufficient_transmission_are_invalid(self):
        for key, value in [("id", "other"), ("duration", 0.5)]:
            bad = turn()
            bad["input_observation"]["transport"][-1][key] = value
            assert input_validity(bad)["status"] == "input_transport_invalid"

    def test_agent_wall_clock_window_rejects_correction(self):
        a = {"node_wall_ms": 1000, "host_monotonic_ms": 0}
        b = {"node_wall_ms": 2000, "host_monotonic_ms": 1000}
        row = {"clock_before": a, "clock_after": b}
        assert wall_window_valid(row)
        b["node_wall_ms"] += 100
        assert not wall_window_valid(row)
