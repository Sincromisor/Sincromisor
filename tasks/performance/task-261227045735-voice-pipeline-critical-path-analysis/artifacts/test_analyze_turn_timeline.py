# ruff: noqa: PT009  # reason: 指定された unittest の検証メソッドを使用する。
"""合成ログによるターン集計の契約試験。"""

from __future__ import annotations

import unittest
from datetime import UTC, datetime, timedelta

from analyze_turn_timeline import analyze, distribution


def fixture(
    speech: int = 1,
    offset: int = 0,
    cache: str = "generated",
    stt: int = 200,
    llm: int = 300,
) -> list[dict]:
    """時刻順が異なるサービスログを合成する。"""
    base = datetime(2026, 1, 1, tzinfo=UTC) + timedelta(seconds=offset)
    rows = []

    def add(at: int, event: str | None = None, **fields: object) -> None:
        rows.append(
            {
                "_time": (base + timedelta(milliseconds=at)).isoformat(),
                "session_id": "test",
                "speech_id": speech,
                "event": event,
                **fields,
            }
        )

    add(
        0,
        "speech_endpoint",
        silence_ms="500",
        reason="model_complete",
        turn_inference_ms="30",
        alignment_wait_ms="5",
    )
    add(-100, "turn_inference", accepted="false")
    add(-50, "turn_inference", accepted="true")
    add(
        10,
        stage="recognition_request_sent",
        sequence_id=speech,
        confirmed="true",
        pending_ms="10",
    )
    add(
        20,
        "recognition_execution",
        confirmed=False,
        queue_wait_ms="15",
        execution_ms="30",
    )
    add(
        30 + stt,
        "recognition_execution",
        sequence_id=speech,
        confirmed="true",
        queue_wait_ms="20",
        execution_ms=str(stt),
        outcome="success",
    )
    add(40 + stt, stage="recognizer_result_received", confirmed=True)
    add(
        50 + stt,
        stage="processor_request_sent",
        speech_id=None,
        sequence_id=speech,
        confirmed=True,
    )
    add(
        50 + stt + llm,
        "conversation_processing",
        sequence_id=speech,
        ttft_ms=str(llm - 50),
        response_time=str(llm / 1000),
        query_time=llm / 1000,
    )
    at = 50 + stt + llm
    add(
        at,
        stage="processor_result_received",
        speech_id=None,
        sequence_id=speech,
        voice_text_present="true",
    )
    add(at + 5, "synthesis_received", request_number="1")
    add(
        at + 20,
        "synthesis_operation",
        stage="audio_query",
        request_number=1,
        duration_ms="15",
    )
    add(
        at + 100,
        "synthesis_delivery",
        request_number="1",
        cache=cache,
        ttfa_ms="60",
        outcome="success",
    )
    add(
        at + 70, stage="synthesizer_result_received", request_id="1", chunk_sequence="0"
    )
    add(
        at + 400,
        "outbound_first_audio_sent",
        request_id="1",
        first_rtp_ms="330",
        queue_wait_ms="300",
        buffer_ready_ms="300",
    )
    return rows


class TimelineTest(unittest.TestCase):
    def test_generated(self) -> None:
        report = analyze(list(reversed(fixture())))
        turn = report["turns"][0]
        self.assertEqual(turn["speech_end_to_first_rtp_ms"], 1450)
        self.assertEqual(turn["phrase_aggregation_ms"], 50)
        self.assertEqual(turn["audio_query_ms"], 15)
        self.assertEqual(turn["turn_inference_rejected_count"], 1)
        self.assertEqual(turn["partial_stt_max_queue_wait_ms"], 15)
        self.assertEqual(turn["outbound_queue_wait_ms"], 300)
        self.assertIsNotNone(turn["processor_request_sent_at"])

    def test_caches(self) -> None:
        report = analyze(fixture(cache="redis") + fixture(2, 20, "s3"))
        self.assertEqual(
            report["by_cache"]["cached"]["speech_end_to_first_rtp_ms"]["count"], 2
        )

    def test_missing(self) -> None:
        rows = [r for r in fixture() if r["event"] != "outbound_first_audio_sent"]
        rows[0].update(
            reason="silence_limit", turn_inference_ms=None, alignment_wait_ms=None
        )
        next(r for r in rows if r["event"] == "conversation_processing")["ttft_ms"] = (
            "null"
        )
        report = analyze(rows)
        self.assertEqual(report["overall"]["speech_end_to_first_rtp_ms"]["count"], 0)
        self.assertEqual(
            report["incomplete_turns"]["by_stage"], {"outbound_first_audio_sent": 1}
        )
        self.assertIsNone(report["turns"][0]["phrase_aggregation_ms"])

    def test_first_phrase(self) -> None:
        rows = fixture()
        for row in list(rows):
            if row.get("request_number") == "1" or row.get("request_id") == "1":
                rows.append(
                    {
                        **row,
                        **(
                            {"request_number": "2"}
                            if "request_number" in row
                            else {"request_id": "2"}
                        ),
                        "ttfa_ms": "9000",
                        "first_rtp_ms": "9000",
                    }
                )
        turn = analyze(rows)["turns"][0]
        self.assertEqual(turn["ttfa_ms"], 60)
        self.assertEqual(turn["first_rtp_ms"], 330)

    def test_gpu(self) -> None:
        rows = fixture() + fixture(2, 20)
        rows.append(
            {
                "event": "recognizer_model_offload",
                "action": "restore_to_cuda",
                "_time": rows[3]["_time"],
                "duration_ms": "100",
            }
        )
        report = analyze(rows)
        first, second = report["turns"]
        self.assertEqual(first["gpu_restore_ms"], 100)
        self.assertTrue(first["gpu_restore_in_turn"])
        self.assertEqual(first["queue_wait_ms"], 20)
        self.assertEqual(second["gpu_restore_count"], 0)
        self.assertEqual(
            report["by_gpu_restore"]["steady"]["speech_end_to_first_rtp_ms"]["count"], 1
        )
        self.assertEqual(
            report["by_gpu_restore"]["with_gpu_restore"]["speech_end_to_first_rtp_ms"][
                "count"
            ],
            1,
        )

    def test_anticorrelation(self) -> None:
        report = analyze(fixture(stt=100, llm=900) + fixture(2, 20, stt=900, llm=100))
        p95 = report["overall"]["speech_end_to_first_rtp_ms"]["p95"]
        self.assertEqual(p95, 1950)
        self.assertLess(p95, distribution([100, 900])["p95"] * 2 + 950)
