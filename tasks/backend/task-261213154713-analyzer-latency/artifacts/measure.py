"""準備後の一接続を逐次処理し、合成開始からの時間と各プロセスのCPU・RSSを測る。"""

import json
import logging
import os
import signal
import subprocess
import sys
import tempfile
from collections.abc import Generator
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Event
from time import perf_counter, sleep
from unittest.mock import Mock

import requests
from sincro_models import VoiceSynthesizerRequest
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager

TASK = Path(__file__).resolve().parents[1]
OUT = Path("work/private-artifacts") / TASK.name
TEXTS = [
    "はい。",
    "明日は晴れそうだから、朝ごはんを食べたら公園まで一緒に散歩しよう。",
    "Sincromisorです。気温は-3℃です。",
]
MODES = ["direct", "standard", "raw", "adjusted"]
PORT = 18081
URL = f"http://127.0.0.1:{PORT}/api/v1/JapaneseAnalyzer/statuses"
CLOCK = os.sysconf("SC_CLK_TCK")
PAGE = os.sysconf("SC_PAGE_SIZE") / 2**20


@contextmanager
def service(mode: str, folder: Path, port: int) -> Generator[tuple[list[int], float]]:
    """準備完了までを別測定し、解析の子ワーカーも資源計測に含める。"""
    if mode == "direct":
        yield [], 0.0
        return
    args = [
        sys.executable,
        str(TASK / "artifacts/probe.py"),
        str(folder / "probe.json"),
        "--port",
        str(PORT),
        "--voicevox-port",
        str(port),
        "--analyzer-mode",
        "voicevox" if mode == "standard" else "mecari",
        "--normalization-rules",
        str(mode == "adjusted"),
        "--mecari-worker",
        "work.agents/mecari-build/mecari_worker",
        "--mecari-model",
        "work.agents/mecari-models/mecari_prons_pitch.bin",
        "--proper-noun-dictionary",
        "sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv"
        if mode == "adjusted"
        else "",
    ]
    env = {k: v for k, v in os.environ.items() if not k.startswith("SINCRO_")}
    start = perf_counter()
    with (
        (folder / "service.log").open("w") as log,
        subprocess.Popen(args, env=env, stdout=log, stderr=log) as proc,
    ):
        try:
            while perf_counter() - start < 45 and proc.poll() is None:
                sleep(0.02)
                try:
                    status = requests.get(URL, timeout=2)
                except requests.ConnectionError:
                    continue
                if status.ok and status.json()["ready"]:
                    break
            else:
                raise RuntimeError("Analyzer unavailable")
            ready = (perf_counter() - start) * 1000
            children = [
                int(child)
                for f in Path(f"/proc/{proc.pid}/task").glob("*/children")
                for child in f.read_text().split()
            ]
            assert len(children) == int(mode != "standard")
            yield [proc.pid, *children], ready
        finally:
            proc.send_signal(signal.SIGINT)
            proc.wait(timeout=10)


class QueryClock(logging.Handler):
    """クエリ取得完了ログを同じ単調時計で刻み、代替を通常結果へ混ぜない。"""

    end: float = 0.0
    source: str = ""
    count: int = 0

    def emit(self, record: logging.LogRecord) -> None:
        row = record.msg
        if (
            isinstance(row, dict)
            and row.get("event") == "synthesis_operation"
            and row["stage"] == "audio_query"
        ):
            self.end = perf_counter()
            self.source = row["query_source"]
            self.count += 1
            assert row["fallback"] is False
            assert row["outcome"] == "success"


def trial(manager, clock, number, index):
    req = VoiceSynthesizerRequest(speech_id=number, message=TEXTS[index], style_id=0)
    ctx = StreamContext(number, Event(), {"speech_id": number})
    start = perf_counter()
    chunks = manager.stream_voice(req, ctx)
    first = next(chunks)
    pcm = perf_counter()
    assert first.pcm
    samples = 0
    for last in chunks:
        if last.final:
            samples = last.sample_offset
    assert samples > 0
    assert ctx.cache_source == "generated"
    assert clock.count == number
    assert start < clock.end < pcm
    assert manager.load_cached_voice.call_count == 1
    assert manager.save_generated_voice.call_count == 1
    manager.save_generated_voice.reset_mock()
    manager.load_cached_voice.reset_mock()
    version = "direct"
    if ctx.analysis is not None:
        assert ctx.analysis.expected == ctx.analysis.actual
        assert ctx.analysis.actual is not None
        version = ctx.analysis.actual.version
    return {
        "index": index,
        "source": clock.source,
        "version": version,
        "query": (clock.end - start) * 1000,
        "pcm": (pcm - start) * 1000,
        "synthesis": (pcm - clock.end) * 1000,
        "samples": samples,
    }


def snapshot(groups: list[list[int]]) -> tuple[list[float], list[float]]:
    cpu, rss = [], []
    for group in groups:
        rows = [
            Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
            for pid in group
        ]
        cpu.append(sum(int(r[11]) + int(r[12]) for r in rows) / CLOCK)
        rss.append(sum(int(r[21]) for r in rows) * PAGE)
    return [*cpu, sum(cpu)], [*rss, sum(rss)]


def observe(folder: Path, groups: list[list[int]]) -> None:
    """別プロセスでRSSを同時採取し、構成全体のピークは各時点の和から求める。"""
    _, peak = snapshot(groups)
    (folder / "ready").touch()
    while not (folder / "end").exists() and os.getppid() != 1:
        _, rss = snapshot(groups)
        peak = list(map(max, peak, rss))
        sleep(0.02)
    (folder / "peak.json").write_text(json.dumps(peak))


def batch(mode, folder, port, engine):
    start = perf_counter()
    clock = QueryClock()
    logger = logging.getLogger("sincro.VoiceSynthesizer")
    logger.setLevel(logging.INFO)
    logger.addHandler(clock)
    discovery = Mock()
    discovery.get_random_worker.return_value = Mock(
        service_address="127.0.0.1", service_port=PORT
    )
    manager = VoiceCacheManager(
        "127.0.0.1",
        port,
        "unused",
        1,
        "unused",
        1,
        "fixture",
        "fixture",
        cache_writer=Mock(),
        analyzer_referrer=None if mode == "direct" else discovery,
    )
    manager.load_cached_voice = Mock(return_value=None)
    manager.save_generated_voice = Mock()
    setup = (perf_counter() - start) * 1000
    with closing(manager), service(mode, folder, port) as (analyzer, ready):
        first = trial(manager, clock, 1, 0)
        groups = [[os.getpid()], [engine], analyzer]
        with subprocess.Popen(
            [sys.executable, __file__, "observe", str(folder), json.dumps(groups)]
        ) as monitor:
            try:
                while not (folder / "ready").exists():
                    if monitor.poll() is not None:
                        raise RuntimeError("Monitor failed")
                    sleep(0.02)
                before, resident = snapshot(groups)
                begin = perf_counter()
                rows = [trial(manager, clock, n + 2, n % 3) for n in range(12)]
                duration = perf_counter() - begin
                after, _ = snapshot(groups)
            finally:
                (folder / "end").touch()
    assert monitor.returncode == 0
    assert all(
        row["source"] == ("direct" if mode == "direct" else "japanese_analyzer")
        for row in [first, *rows]
    )
    data = {
        "mode": mode,
        "setup": setup,
        "ready": ready,
        "first": first,
        "rows": rows,
        "duration": duration,
        "cpu": [a - b for a, b in zip(after, before, strict=True)],
        "resident": resident,
    }
    (folder / "data.json").write_text(json.dumps(data))


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "observe":
        observe(Path(sys.argv[2]), json.loads(sys.argv[3]))
    elif sys.argv[1] == "batch":
        batch(sys.argv[2], Path(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]))
    else:
        OUT.mkdir(parents=True, exist_ok=True, mode=0o700)
        dest = Path(tempfile.mkdtemp(dir=OUT))
        logging.basicConfig(level=logging.INFO)
        for i, mode in enumerate([*MODES, *reversed(MODES)]):
            folder = dest / f"{i}-{mode}"
            folder.mkdir()
            logging.getLogger(__name__).info("%s", folder)
            subprocess.run(
                [sys.executable, __file__, "batch", mode, str(folder), *sys.argv[1:]],
                check=True,
            )
