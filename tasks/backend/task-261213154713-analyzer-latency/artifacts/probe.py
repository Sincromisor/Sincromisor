"""単一要求ずつ処理する実解析プロセスで、モデル準備と解析・上流呼出しの時間を分ける。"""

import json
import runpy
import sys
from pathlib import Path
from time import perf_counter

from japanese_analyzer.mecari.runtime import MecariRuntime
from japanese_analyzer.mecari_analyzer import MecariQueryAnalyzer
from japanese_analyzer.voicevox_client import VoiceVoxQueryClient

samples: dict[str, list[float]] = {}


def measure(owner: type, name: str) -> None:
    original = getattr(owner, name)
    values = samples[name] = []

    def timed(*args, **kwargs):
        start = perf_counter()
        result = original(*args, **kwargs)
        values.append((perf_counter() - start) * 1000)
        return result

    setattr(owner, name, timed)


if __name__ == "__main__":
    dest = Path(sys.argv.pop(1))
    measure(MecariRuntime, "start")
    measure(MecariQueryAnalyzer, "plan")
    measure(VoiceVoxQueryClient, "audio_query")
    measure(VoiceVoxQueryClient, "accent_phrases_and_sampling_rate")
    try:
        runpy.run_path(
            "sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py",
            run_name="__main__",
        )
    finally:
        dest.write_text(json.dumps(samples))
