"""時計補正とMCP台帳の照合で、欠測と呼出し0件を取り違えないことを確認する。"""

import sqlite3
import tempfile
import unittest
from pathlib import Path

from join_browser import agent_result, join_turns
from trial_clock import map_wall


class BrowserMeasurementTest(unittest.TestCase):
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
