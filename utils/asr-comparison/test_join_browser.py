"""時計補正とMCP台帳の照合で、欠測と呼出し0件を取り違えないことを確認する。"""

import sqlite3
import tempfile
import unittest
from pathlib import Path

from browser_agent_result import agent_result
from browser_intervals import playback_intervals
from join_browser import join_turns
from trial_clock import map_wall


class BrowserMeasurementTest(unittest.TestCase):
    def test_clock_uncertainty_does_not_hide_large_inversion(self):
        turn = {
            "clock_before": {
                "browser_ms": 0,
                "host_monotonic_ms": 1000,
                "round_trip_ms": 100,
            },
            "clock_after": {
                "browser_ms": 1000,
                "host_monotonic_ms": 2000,
                "round_trip_ms": 80,
            },
            "input": {
                "sample_rate": 1000,
                "samples": 200,
                "voiced_samples": 100,
                "scheduled_browser_ms": 100,
                "last_voiced_sample": 100,
            },
            "input_observation": {
                "ended": True,
                "error": None,
                "processed_samples": 200,
                "voiced_samples": 100,
                "first_voiced_audio_ms": 110,
                "last_voiced_audio_ms": 200,
                "clocks": [
                    {"audio_ms": t, "browser_ms": t, "width_ms": 0, "state": "running"}
                    for t in (0, 300)
                ],
                "transport": [
                    {"id": "a", "packets": n, "bytes": n, "energy": n, "duration": n}
                    for n in (0, 1)
                ],
            },
            "first_phrase": {"browser_ms": 500},
            "audio_start": {"browser_ms": 600},
        }
        samples = [{"wall_ms": t, "monotonic_ns": t * 1_000_000} for t in (1000, 2000)]
        for voice, expected in [
            (1490, "ordered"),
            (1520, "within_clock_uncertainty"),
            (1600, "unobserved_or_clock_discontinuity"),
        ]:
            result = playback_intervals(
                turn, {"wall_ms": 1300}, {"wall_ms": voice}, samples
            )
            assert result["clock_alignment"] == expected
            assert result["browser_clock_uncertainty_ms"] == 50
            assert (result["endpoint_to_browser_phrase_ms"] is None) == (voice == 1600)

    def test_mixed_output_and_missing_input_never_become_onset_zero(self):
        turn = {
            "first_phrase": {"browser_ms": 10},
            "audio_start": {"browser_ms": 20},
            "overlapping": True,
        }
        result = playback_intervals(turn, None, None, [])
        assert result["phrase_to_output_ms"] is None
        assert result["last_voiced_to_endpoint_ms"] is None
        assert result["browser_clock_uncertainty_ms"] is None
        assert result["audio_attribution"] == "overlap_unseparated"

    def test_clock_step(self):
        for step in (200, -200):
            samples = [
                {"wall_ms": wall, "monotonic_ns": tick * 1_000_000}
                for tick, wall in [(0, 1000), (100, 1100), (200, 1200 + step)]
            ]
            assert map_wall(1100 if step > 0 else 1050, samples) is None

    def test_tool_ledger(self):
        turn = {"clock_before": {"node_wall_ms": 0}, "clock_after": {"node_wall_ms": 9}}
        request = {
            "service": "agent-server",
            "wall_ms": 2,
            "event": "agent_request_started",
        }
        tool = {**request, "event": "mcp_tool_started", "wall_ms": 3}
        call = {"wall_ms": 4, "room": "試験室", "weekday": "木曜"}
        for logs, ledger, observed in [
            ([request], [], True),
            ([request], None, False),
            ([request], [call], False),
            ([request, tool], [call], True),
        ]:
            result = agent_result(turn, logs, [], ledger, {"wall_ms": 1})
            assert result["observed"]["tools"] == observed
            assert result["tools"] == ledger

    def test_overlapping_turn_windows(self):
        turn = {
            "speech_id": 1,
            "fixture": "weekday",
            "clock_before": {"node_wall_ms": 0},
            "clock_after": {"node_wall_ms": 10},
            "input": {"sample_rate": 16000, "scheduled_browser_ms": None},
            "first_phrase": None,
            "audio_start": None,
        }
        events = [
            {
                "service": "sincro-rtc",
                "event": "speech_endpoint",
                "wall_ms": 1,
                "speech_id": sid,
            }
            for sid in [1, 2]
        ]
        events += [
            {"service": "agent-server", "event": "agent_request_started", "wall_ms": ms}
            for ms in [4, 20]
        ]
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / "history.db"
            with sqlite3.connect(db) as conn:
                conn.execute("CREATE TABLE mastra_messages(role, createdAt, thread_id)")
            run = {"session_id": "test", "turns": [turn, {**turn, "speech_id": 2}]}
            records = join_turns(run, events, db, [], [])
        for record in records:
            assert not record["observed"]["tools"]
            assert record["tools"] is None
