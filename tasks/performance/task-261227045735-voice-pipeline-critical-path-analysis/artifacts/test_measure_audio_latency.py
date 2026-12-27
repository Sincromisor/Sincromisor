# ruff: noqa: PT009  # reason: 指定された unittest の検証メソッドを使用する。
"""実音声を使わず、既知のサンプル位置で同時録音の計測を検証する。"""

from __future__ import annotations

import tempfile
import unittest
import wave
from array import array
from pathlib import Path

from measure_audio_latency import measure


class AudioTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = str(Path(self.temp.name) / "synthetic.wav")
        left = [(100, 400), (4000, 4200), (4900, 5200), (8500, 8800)]
        right = [(700, 1000), (5700, 6000), (9100, 9400)]
        samples = array("h")
        for frame in range(1000):
            ms = frame * 10
            l, r = (
                8192 if any(start <= ms < end for start, end in channel) else 0
                for channel in (left, right)
            )
            samples.extend(array("h", [l, r]) * 480)
        with wave.open(self.path, "wb") as wav:
            wav.setparams((2, 2, 48000, 0, "NONE", "not compressed"))
            wav.writeframes(samples.tobytes())

    def test_detection(self) -> None:
        report = measure(self.path)
        self.assertEqual(len(report["turns"]), 3)
        for turn, expected in zip(report["turns"], (300, 500, 300), strict=True):
            self.assertAlmostEqual(turn["audio_e2e_ms"], expected, delta=10)
            self.assertAlmostEqual(turn["latency_samples"], expected * 48, delta=480)

    def test_manifest_and_comparison(self) -> None:
        manifest = [{"speech_end_sample": end * 48} for end in (400, 5200, 8800)]
        timeline = [{"speech_end_to_first_rtp_ms": v} for v in (200, 600, -2000)]
        turns = measure(self.path, manifest=manifest, timeline=timeline)["turns"]
        self.assertEqual(turns[0]["playback_overhead_ms"], 100)
        self.assertEqual(turns[0]["warnings"], [])
        self.assertIn("clock_or_scale_mismatch", turns[1]["warnings"])
        self.assertIn("negative_overhead", turns[1]["warnings"])
        self.assertIn("clock_or_scale_mismatch", turns[2]["warnings"])

    def test_early_response(self) -> None:
        manifest = [{"speech_end_sample": end * 48} for end in (800, 5200, 8800)]
        turn = measure(self.path, manifest=manifest)["turns"][0]
        self.assertTrue(turn["early_response"])
        self.assertEqual(turn["audio_e2e_ms"], -100)
