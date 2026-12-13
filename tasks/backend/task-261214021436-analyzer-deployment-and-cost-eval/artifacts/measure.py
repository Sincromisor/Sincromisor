"""本番の逐次合成を同時に開始し、全接続の終端まで測定する。"""

import hashlib
import json
import logging
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing
from pathlib import Path
from threading import Barrier, Event
from time import perf_counter, sleep
from unittest.mock import Mock

import requests
from placement import MODES, OUT, PORT, WORKER, children, connection, service
from sincro_models import VoiceSynthesizerRequest
from voice_synthesizer.voice_stream import StreamContext
from voice_synthesizer.VoiceSynthesizer import VoiceCacheManager

TEXTS = (
    "はい。",
    "明日は晴れそうだから、朝ごはんを食べたら公園まで一緒に散歩しよう。",
    "Sincromisorです。気温は-3℃です。",
)
CLOCK = os.sysconf("SC_CLK_TCK")
PAGE = os.sysconf("SC_PAGE_SIZE") / 2**20


class QueryClock(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.events = {}

    def emit(self, record: logging.LogRecord) -> None:
        msg = record.msg
        if (
            isinstance(msg, dict)
            and msg.get("event") == "synthesis_operation"
            and msg["stage"] == "audio_query"
        ):
            key = msg["speech_id"]
            if key in self.events or msg["outcome"] != "success":
                raise RuntimeError("クエリ重複または失敗")
            self.events[key] = (perf_counter(), msg)


clock = QueryClock()
logger = logging.getLogger("sincro.VoiceSynthesizer")
logger.addHandler(clock)
logger.setLevel(logging.INFO)


def trial(manager: VoiceCacheManager, number: int, index: int, gate: Barrier) -> dict:
    req = VoiceSynthesizerRequest(speech_id=number, message=TEXTS[index], style_id=0)
    ctx = StreamContext(number, Event(), {"speech_id": number})
    gate.wait(timeout=30)
    start = perf_counter()
    chunks = manager.stream_voice(req, ctx)
    first = next(chunks)
    pcm = perf_counter()
    samples = 0
    for chunk in chunks:
        if chunk.final:
            samples = chunk.sample_offset
    query, msg = clock.events.pop(number)
    if (
        not first.pcm
        or samples <= 0
        or not start < query < pcm
        or ctx.cache_source != "generated"
        or ctx.query is None
    ):
        raise RuntimeError("逐次合成未完了")
    counts = []
    for action in (manager.load_cached_voice, manager.save_generated_voice):
        if not isinstance(action, Mock):
            raise TypeError
        counts.append(action.call_count)
        action.reset_mock()
    actual = ctx.analysis.actual if ctx.analysis else None
    return {
        "number": number,
        "index": index,
        "start": start,
        "query": (query - start) * 1000,
        "pcm": (pcm - start) * 1000,
        "samples": samples,
        "source": msg["query_source"],
        "fallback": msg["fallback"],
        "cache": counts,
        "match": ctx.analysis is None or actual == ctx.analysis.expected,
        "version": actual.version if actual else "direct",
        "mode": actual.mode if actual else "direct",
        "digest": hashlib.sha256(ctx.query.model_dump_json().encode()).hexdigest(),
        "kana": ctx.query.kana,
    }


def snapshot(pids: list[int]) -> tuple[list[float], list[float]]:
    cpu, rss = [], []
    for pid in pids:
        row = (
            Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
            if pid
            else []
        )
        cpu.append((int(row[11]) + int(row[12])) / CLOCK if row else 0.0)
        rss.append(int(row[21]) * PAGE if row else 0.0)
    return [*cpu, sum(cpu)], [*rss, sum(rss)]


def observe(folder: Path, pids: list[int]) -> None:
    _, peak = snapshot(pids)
    (folder / "ready").touch()
    while not (folder / "end").exists() and os.getppid() != 1:
        _, rss = snapshot(pids)
        peak = list(map(max, peak, rss))
        sleep(0.02)
    (folder / "peak.json").write_text(json.dumps(peak))


def wave(
    pool: ThreadPoolExecutor, managers: list[VoiceCacheManager], offset: int
) -> list[dict]:
    gate = Barrier(len(managers))
    jobs = [
        pool.submit(
            trial, m, offset + i + 1, (offset + i) % 3 if offset >= 0 else 0, gate
        )
        for i, m in enumerate(managers)
    ]
    return [job.result() for job in jobs]


def batch(folder: Path, mode: str, n: int, engine: int) -> None:
    with ExitStack() as stack:
        backend, http = stack.enter_context(service(mode, folder))
        managers = [
            stack.enter_context(closing(connection(mode, backend))) for _ in range(n)
        ]
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=n))
        worker = children(http or os.getpid())
        if len(worker) != int(mode.endswith("mecari")):
            raise RuntimeError("ワーカー数不一致")
        pids = [os.getpid(), engine, http or 0, *(worker or [0])]
        warm = wave(pool, managers, 24)
        with subprocess.Popen(
            [sys.executable, __file__, "observe", str(folder), json.dumps(pids)]
        ) as monitor:
            try:
                while not (folder / "ready").exists():
                    if monitor.poll() is not None:
                        raise RuntimeError("監視起動失敗")
                    sleep(0.02)
                before, resident = snapshot(pids)
                rows = [
                    row
                    for offset in range(0, 24, n)
                    for row in wave(pool, managers, offset)
                ]
                after, last = snapshot(pids)
            finally:
                (folder / "end").touch()
        if monitor.returncode or clock.events:
            raise RuntimeError("計測失敗")
        data = {
            "mode": mode,
            "n": n,
            "rows": rows,
            "warm": warm,
            "pids": pids,
            "resident": resident,
            "last": last,
            "cpu": [a - b for a, b in zip(after, before, strict=True)],
        }
        (folder / "data.json").write_text(json.dumps(data))


def run(engine: int) -> None:
    if (
        hashlib.sha256(WORKER.read_bytes()).hexdigest()
        != "8d95853cb8bc0ac1d93a3b717b84d2205d6131b7b04ca236d6ac5c6d9bba3fa0"
    ):
        raise RuntimeError("ワーカー版不一致")
    if requests.get(f"http://127.0.0.1:{PORT}/core_versions", timeout=5).json() != [
        "0.17.0"
    ]:
        raise RuntimeError("コア版不一致")
    OUT.mkdir(parents=True, exist_ok=True, mode=0o700)
    dest = Path(tempfile.mkdtemp(dir=OUT))
    for i, n in enumerate((1, 4, 8)):
        for mode in MODES[i:] + MODES[:i]:
            folder = dest / f"{n}-{mode}"
            folder.mkdir()
            logging.getLogger(__name__).warning("%s", folder)
            subprocess.run(
                [
                    sys.executable,
                    __file__,
                    "batch",
                    str(folder),
                    mode,
                    str(n),
                    str(engine),
                ],
                check=True,
            )


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "observe":
        observe(Path(sys.argv[2]), json.loads(sys.argv[3]))
    elif sys.argv[1] == "batch":
        batch(Path(sys.argv[2]), sys.argv[3], int(sys.argv[4]), int(sys.argv[5]))
    else:
        run(int(sys.argv[1]))
